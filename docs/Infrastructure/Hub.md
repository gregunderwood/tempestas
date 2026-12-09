# Hub

## What it is

The hub is the app that will live at `tempestas.app`: the one place to sign in and, in later
steps, open the sites you have been given. It is two apps in this monorepo:

- **`apps/hub`**, NestJS with its own PostgreSQL database. It signs people in, keeps their
  sessions, and issues the single-use tickets that will carry a person to a site's subdomain.
- **`apps/hub-web`**, Angular, with the sign-in page, the sites a person may open, the owner's
  access page and the refusal page.

It never talks to a controller, a node or the broker. Nothing here changes what can reach a
relay. Reaching a site's dashboard through the hub is a later issue, with its own section in
[Safety](../Safety.md).

## Key files

- [../../apps/hub/src/app/config/hub-config.ts](../../apps/hub/src/app/config/hub-config.ts): every setting, and what makes the hub refuse to boot
- [../../apps/hub/src/app/identity/identity-provider.ts](../../apps/hub/src/app/identity/identity-provider.ts): the identity port
- [../../apps/hub/src/app/identity/oidc-identity-provider.ts](../../apps/hub/src/app/identity/oidc-identity-provider.ts): Google, or any OpenID provider, through `openid-client`
- [../../apps/hub/src/app/auth/sign-in.service.ts](../../apps/hub/src/app/auth/sign-in.service.ts): who gets in
- [../../apps/hub/src/app/auth/sessions.service.ts](../../apps/hub/src/app/auth/sessions.service.ts): sessions, refresh rotation and reuse detection
- [../../apps/hub/src/app/tickets/site-tickets.service.ts](../../apps/hub/src/app/tickets/site-tickets.service.ts): hand-off tickets
- [../../apps/hub/src/app/sites/grants.service.ts](../../apps/hub/src/app/sites/grants.service.ts): who may view which site, and the history of every grant and revoke
- [../../apps/hub/src/app/sites/site-hand-off.service.ts](../../apps/hub/src/app/sites/site-hand-off.service.ts): the only way to a site's ticket
- [../../apps/hub/src/testing/fake-oidc-issuer.ts](../../apps/hub/src/testing/fake-oidc-issuer.ts): the OpenID provider used in tests, walkthroughs and local development
- [../../apps/hub/src/app/hub.api.postgres.ts](../../apps/hub/src/app/hub.api.postgres.ts): the whole sign-in over HTTP, against real Postgres
- [../../infra/hub/src/hub-config.ts](../../infra/hub/src/hub-config.ts): the hub's AWS stacks, as one nuwa config
- [../../infra/hub/src/tailnet.ts](../../infra/hub/src/tailnet.ts): how the host joins the tailnet at first boot
- [../../deploy/hub/nuwa.env](../../deploy/hub/nuwa.env): what a release ships, which secrets it reads, how it migrates
- [../../deploy/hub/docker-compose.yml](../../deploy/hub/docker-compose.yml) and [../../deploy/hub/caddy/Caddyfile](../../deploy/hub/caddy/Caddyfile): the three containers and what Caddy serves
- [../../deploy/hub/smoke-check.sh](../../deploy/hub/smoke-check.sh): what every deploy checks from outside
- [../../.github/workflows/hub-deploy.yml](../../.github/workflows/hub-deploy.yml): the deploy and the rollback

## How it works

### Who gets in

1. **Sign in with Google** sends the browser to `/api/auth/sign-in`. The hub remembers a fresh
   state, nonce and PKCE verifier, sets the state in a cookie, and redirects to the provider.
2. The provider sends the browser back to `/api/auth/callback`. The hub refuses the reply unless
   its state matches this browser's cookie and a remembered attempt, which it uses once. Then
   `openid-client` exchanges the code and checks the ID token's signature, issuer, audience and
   nonce.
3. **Only invited people get in.** The email must be verified by the provider and must belong
   to someone the owner invited. Anyone else lands on `/refused?reason=…`, and nothing about
   them is stored.
4. **The first account to sign in keeps the invitation.** Its OIDC `sub` is stored, and a later
   sign-in with the same email but another `sub` is refused, because an address can change hands.
   That refusal reads as "not invited", so it never confirms the address was invited.
5. The owner is whoever `HUB_OWNER_EMAIL` names. At boot that email is made the owner, and nobody
   else is.

A failed or refused sign-in is logged as a warning with its reason, such as
`Sign-in refused: not-invited`, never with the email or a token. A wrong client ID, secret or
redirect URI shows as `Sign-in failed: the provider answered 401 invalid_client (…)`, so look
there first when the Google client is new. A reused refresh token is logged too, by session id
only: `Refresh token reused; ended session <id>`.

Every sign-in happens at the hub's own address, because Google does not accept wildcard callback
URLs. A site's subdomain will get its own cookie from a single-use ticket instead (#328, #329).

### Sessions

- **An access cookie** (15 minutes) names the session, signed with `HUB_SESSION_KEY`. Every
  request also checks that the session is live, so the owner's revoke takes effect at once.
- **A refresh cookie** (14 days) is rotated on every use, and only its hash is stored. A used
  refresh token coming back means it was copied, so the whole session ends. Two tabs refreshing at
  the same moment, as when a browser restores both after the access cookie has lapsed, look the same
  and sign the person out. That fails safe, so there is no grace window for a token just rotated;
  add one only if it bites.
- **A session expires** when its latest refresh token does, so one abandoned without signing out
  drops off the owner's list after 14 days.
- **A change must come from the hub's own pages.** Every `POST`, `PUT`, `PATCH` and `DELETE` needs
  an `Origin` equal to `HUB_PUBLIC_ORIGIN`, or gets 403 `FOREIGN_ORIGIN`, and only JSON bodies are
  parsed. A site's subdomain is same-site, so its pages could otherwise post with the Lax cookie.
- **All cookies are host-only**, `Secure`, `HttpOnly`, and named `__Host-…`, so a page served from
  a site's subdomain can never set or read them.

### Sites and grants

A site is a slug, which becomes its subdomain, a display name and its leader's tailnet address.
The owner enters each one from a shell. A grant gives one invited person one role on one site,
and the only role is `viewer`: the `site_grants` table refuses any other, as does the API. Nobody
can change anything at a site through the hub; the owner does that over Tailscale directly.

- **Every grant and revoke** writes a line to `site_grant_events`, in the same transaction, with
  who did it and when. Revoking deletes the live grant and any unredeemed ticket for that person
  and site.
- **The sites list** shows the owner every site, to manage it, and anyone else only the sites
  they hold a grant on, read fresh on every request.
- **A ticket** goes only to a person holding a live grant on that site, the owner included, so the
  owner lists every site but opens only those they granted themselves with `grant-viewer`. Anyone
  else gets 403 `SITE_ACCESS_DENIED` and no ticket row is written; an unknown site is 404. Issuing
  holds the grant row `FOR SHARE`, so a revoke at the same moment waits and then deletes the
  ticket.

| Request                                    | Who       | Does                                       |
| ------------------------------------------ | --------- | ------------------------------------------ |
| `GET /api/sites`                           | signed in | every site for the owner, else the granted |
| `POST /api/sites/:slug/ticket`             | signed in | a hand-off ticket, with a live grant only  |
| `GET /api/sites/access`                    | owner     | every site, its viewers and its history    |
| `POST /api/sites/:slug/grants`             | owner     | grants `{ email, role: 'viewer' }`         |
| `DELETE /api/sites/:slug/grants/:personId` | owner     | revokes that person's grant                |

### Owner commands

| Request                                                        | Who     | Does                                   |
| -------------------------------------------------------------- | ------- | -------------------------------------- |
| `GET /api/people`                                              | owner   | everyone invited, oldest first         |
| `POST /api/people/invitations`                                 | owner   | invites `{ email }`; 409 when known    |
| `GET /api/sessions`                                            | owner   | every unexpired, unended session       |
| `DELETE /api/sessions/:id`                                     | owner   | ends that session now                  |
| `node main.js invite <email>`                                  | a shell | invites before anyone can sign in      |
| `node main.js add-site <slug> <leader address> <display name>` | a shell | enters a site                          |
| `node main.js grant-viewer <slug> <email>`                     | a shell | grants viewer, recorded as the owner's |

### Running it locally

```bash
docker compose up -d
docker exec tempestas-db psql -U tempestas -c "CREATE DATABASE tempestas_hub"
cp apps/hub/.env.example apps/hub/.env
npx nx build hub && node dist/apps/hub/main.js migrate:run
tools/seed-hub-development.sh   # two made-up sites, invites, viewer on one for the visitor
npx nx fake-issuer hub          # an OpenID provider on :7199, no Google needed
node dist/apps/hub/main.js      # the hub on :7100
npx nx serve hub-web            # http://localhost:4300
```

The fake issuer offers five accounts: the owner, an invited visitor, an invited newcomer, a
stranger nobody invited, and an account whose email is not verified. The seed invites the visitor
and the newcomer; `--without-grants` leaves the visitor with no grant, as the grants walkthrough
expects. It only accepts the redirect addresses it was
started with, and the hub only allows plain HTTP to an issuer on this machine.

### Showing it in a PR

The hub is the `hub` app in [ptah.config.json](../../ptah.config.json), so a showcase plan item
with `"app": "hub"` is checked against hub-web's pages and the hub's API, and captured by the same
ptah commands as the controller:

```bash
ptah screenshots <pr>                           # the plan's items, each on its own app
ptah screenshots --app hub <pr> sign-in refused # hub pages given by hand
ptah walkthrough --local --app hub              # every hub walkthrough, posted nowhere
```

Each starts its own throwaway stack, away from the dev stack's ports: the fake sign-in, the hub
with made-up people, and hub-web, through `tools/hub-showcase-app.sh` for screenshots and API
examples and `tools/hub-e2e-stack.sh` for walkthroughs. The walkthroughs live in
`apps/web-e2e/src/hub-walkthroughs/`, apart from the controller's, since they record on that
stack; `npx nx record-hub-walkthroughs web-e2e` runs them with no player. How the captures work is
in [Showcase](../Showcase.md).

### Setting up Google

Once per deployment, in the Google Cloud console:

1. Create a project, for example `tempestas-hub`.
2. **APIs & Services → OAuth consent screen**: choose External, give the app's name and your
   support email, and add only the `openid`, `email` and `profile` scopes. These are not sensitive
   scopes, so Google's app review does not apply. Publish the app, or add each person as a test
   user while it is in Testing.
3. **Credentials → Create credentials → OAuth client ID**: a Web application, with
   `https://tempestas.app/api/auth/callback` as its redirect URI. Add
   `http://localhost:4300/api/auth/callback` to sign in with Google locally.
4. Put the client ID and secret in `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`, and set
   `OIDC_ISSUER_URL=https://accounts.google.com`. In production they live in SSM, never in the
   image or the repository.

## Hosting

The hub runs at `https://tempestas.app` on a host of its own, built from the shared blueprint in
[gregunderwood/nuwa](https://github.com/gregunderwood/nuwa), in wayfinder's AWS account
(742188596859, `ca-central-1`). It never shares wayfinder's host: the hub holds a tailnet path to
a greenhouse leader, and nothing else may sit on that machine.

### What runs where

| Piece                    | Where                                                                                                      |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| DNS, the Elastic IP, ECR | `TempestasHubFoundation`: the `tempestas.app` zone, a CAA record for Let's Encrypt only, `tempestas-hub/*` |
| The host                 | `TempestasHubHost`: one `t4g.small`, Amazon Linux 2023, reached by SSM only, no SSH                        |
| The data                 | A retained 10 GB volume at `/var/lib/tempestas-hub`: Postgres and Caddy's certificates                     |
| Backups                  | Nightly and before every release, to `tempestas-hub-backups-742188596859`, kept 30 days                    |
| The uptime check         | `TempestasHubUptime` in `us-east-1`: Route 53 fetches `/api/health` every 30 s                             |
| Secrets                  | SSM SecureStrings under `/tempestas-hub/production/`, read into a root-only `.env` at each release         |

On the host, Docker Compose runs three containers from `deploy/hub/`:

- **`caddy`**: an image built from `deploy/hub/caddy.Dockerfile`, which bakes `hub-web` in as
  static files. It serves them, sends `/api/*` to the hub, and gets the certificate from Let's
  Encrypt on the first request. There is no server-side rendering, since nothing here is for
  search engines.
- **`hub`**: `apps/hub`, built from `deploy/hub/hub.Dockerfile`, with Google as its issuer.
- **`postgres`**: Postgres 17, the hub's own database.

Only the apex is served for now. Each site's subdomain, with on-demand TLS so Caddy asks the hub
whether a site exists before requesting its certificate, comes with the proxy (#329).

### Deploying and rolling back

- **A merge to `main` that touches the hub deploys it.** `Deploy hub` runs the gate, then nuwa's
  workflow builds both images for arm64, tagged with the commit SHA, releases them over SSM, and
  runs `deploy/hub/smoke-check.sh`. A release backs the database up, migrates, waits for every
  container to be healthy, and puts the previous images back by itself when they are not.
- **Roll back** by running `Deploy hub` by hand with the SHA to return to:

  ```bash
  gh workflow run hub-deploy.yml -f sha=<full commit SHA>
  ```

  Only a commit on `main`'s first-parent line is accepted. Each one is a squash or merge commit,
  which the gate ran on when it was pushed to `main`; a merged branch's own commits are not on that
  line and are refused. Rebase merging is turned off in this repository for that reason: it would
  put every commit of a branch on the line, though the gate ran only on the last. Nothing is rebuilt
  while that SHA's images are still in ECR, which keeps the last 20 of each. An older SHA, or a
  `main` commit that never touched the hub and so was never deployed, is built fresh from its source
  first. The schema stays where it is, which is safe as long as migrations expand before they
  contract.

- **Before pushing a change to `deploy/hub/`**, run the release on this machine. It builds both
  images, runs the compose file and Caddyfile with throwaway secrets, and runs the same smoke
  check against them:

  ```bash
  npx nx install hub-infra
  deploy/hub/run-locally.sh
  ```

- **A change to `infra/hub/`** is deployed by hand, after reading the diff:

  ```bash
  AWS_PROFILE=wayfinder npx nx diff hub-infra
  cd infra/hub && AWS_PROFILE=wayfinder npx cdk deploy <stack>
  ```

- **A shell on the host**: `aws ssm start-session --target <InstanceId>`, where the `InstanceId`
  is the output of `TempestasHubHost`. The release lives in `/opt/tempestas-hub`; run compose
  from there, as `docker compose ps`.

nuwa is pinned by commit in `infra/hub/package.json` and in `hub-deploy.yml`. Move both together,
since the host scripts a deploy runs come from the package.

### The tailnet

At first boot the host installs Tailscale and joins the tailnet as `tag:hub`. It reads a Tailscale
OAuth client secret from SSM into a root-only file under `/run`, with the boot log's tracing off,
passes it as `--auth-key=file:`, and deletes it. An unreadable or empty secret stops the boot
rather than leaving Tailscale waiting for a login. Funnel and Tailscale SSH stay off.

No container can read that secret: the host's metadata service answers one network hop only, so
the instance role, and every secret it may read, is out of reach of the hub and Caddy.

The hub does not use the tailnet yet; the proxy (#329) will. The tailnet policy keeps what it can
reach to one port on the leader, and lets nothing reach it. That holds only when no rule lets
everyone reach everything, so the policy file must keep neither default allow-all: the
`{ "src": ["*"], "dst": ["*"], "ip": ["*"] }` grant, nor, in an older tailnet, the
`{ "action": "accept", "src": ["*"], "dst": ["*:*"] }` entry under `"acls"`. Replace them with the
grants your own devices and the greenhouse boxes need, none of which may have `*` as its source or
name `tag:hub` as a destination. The whole policy then reads:

```jsonc
{
  "tagOwners": {
    "tag:hub": ["autogroup:admin"],
  },
  "hosts": {
    "leader": "<taldain's tailnet IP, the leader today>",
  },
  "grants": [
    // Your own devices and the greenhouse boxes, among themselves; adjust to what they need.
    { "src": ["autogroup:member"], "dst": ["autogroup:member"], "ip": ["*"] },
    // The hub reaches the leader's API and nothing else.
    { "src": ["tag:hub"], "dst": ["leader"], "ip": ["tcp:7000"] },
  ],
  // Tailscale refuses to save a policy that fails these.
  "tests": [
    {
      "src": "tag:hub",
      "accept": ["leader:7000"],
      "deny": ["leader:22", "leader:1883", "leader:5432", "<another tailnet device>:22"],
    },
    {
      "src": "<your Tailscale login>",
      "deny": ["tag:hub:22", "tag:hub:80", "tag:hub:443", "tag:hub:7100"],
    },
  ],
}
```

Replacing the host joins a new machine, so remove the old one in the admin console.

### First-time setup

Once, in this order. Each step names who can do it.

1. **Deploy the foundation**, after reading the diff:
   `cd infra/hub && AWS_PROFILE=wayfinder npx cdk deploy TempestasHubFoundation`.
2. **Point `tempestas.app` at the zone**: set the `NameServers` output as the domain's custom DNS
   at Namecheap.
3. **Add the redirect URI** `https://tempestas.app/api/auth/callback` to the Google OAuth client,
   as in [Setting up Google](#setting-up-google).
4. **Put the secrets in SSM.** From a shell holding the Google client in an env file, so no value
   is typed or printed:

   ```bash
   (
     set -a && . ~/.config/tempestas/hub-google.env && set +a
     put_secret() {
       aws ssm put-parameter --profile wayfinder --region ca-central-1 --type SecureString \
         --name "/tempestas-hub/production/$1" --value="$2" --overwrite >/dev/null
     }
     put_secret oidc-client-id "$OIDC_CLIENT_ID"
     put_secret oidc-client-secret "$OIDC_CLIENT_SECRET"
     put_secret owner-email "$HUB_OWNER_EMAIL"
     put_secret database-password "$(openssl rand -hex 32)"
     put_secret session-key "$(openssl rand -base64 48)"
   )
   ```

   Never overwrite `database-password` once the database exists: Postgres keeps the first one.

5. **Create a Tailscale OAuth client** in the admin console, under Settings, OAuth clients:
   with write access to Auth Keys, limited to `tag:hub`. An OAuth client never expires, unlike an
   auth key, so a host replaced months later still joins. Store its secret without echoing it,
   then apply the tailnet policy above:

   ```bash
   read -rsp 'Tailscale OAuth client secret: ' tailscale_oauth_secret && echo
   aws ssm put-parameter --profile wayfinder --region ca-central-1 --type SecureString \
     --name /tempestas-hub/production/tailscale-oauth-client-secret \
     --value="$tailscale_oauth_secret" --overwrite >/dev/null
   unset tailscale_oauth_secret
   ```

   To rotate it, generate a new secret, store it with the same command and revoke the old
   client. A running host is unaffected, since the secret is read only at first boot.

6. **Deploy the host**: `npx cdk deploy TempestasHubHost`. It needs the Tailscale secret already in SSM.
7. **Connect GitHub**: a `hub-production` environment that accepts only `main`, with its
   `AWS_DEPLOY_ROLE_ARN` variable set to the foundation's `DeployRoleArn` output.
8. **Release**: merge, or run `gh workflow run hub-deploy.yml`.
9. **Deploy the uptime check** once the site answers, so it never alarms on a site not yet built:
   `npx cdk deploy TempestasHubUptime`. Then subscribe to both alert topics, as nuwa's README
   shows.

## Pitfalls

- **`openid-client` is an ES module only.** The hub compiles with `module: node20`, which lets the
  CommonJS bundle `require()` it on Node 22. Keep that setting in `apps/hub/tsconfig*.json`.
- **The round-trip target compiles with SWC**, not esbuild, because the API spec boots the real
  `AppModule` and Nest injects by decorator metadata, which esbuild does not emit.

## When to update this file

- A setting is added or changes meaning
- Who may sign in, or what a session allows, changes
- The hub starts to reach a site
- Anything the host runs, how it is deployed or rolled back, or what it may reach on the tailnet
