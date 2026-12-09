# Hub

## What it is

The hub is the app that will live at `tempestas.app`: the one place to sign in and, in later
steps, open the sites you have been given. It is two apps in this monorepo:

- **`apps/hub`**, NestJS with its own PostgreSQL database. It signs people in, keeps their
  sessions, and issues the single-use tickets that will carry a person to a site's subdomain.
- **`apps/hub-web`**, Angular, with the sign-in page, a signed-in home and the refusal page.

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
- [../../apps/hub/src/testing/fake-oidc-issuer.ts](../../apps/hub/src/testing/fake-oidc-issuer.ts): the OpenID provider used in tests, walkthroughs and local development
- [../../apps/hub/src/app/hub.api.postgres.ts](../../apps/hub/src/app/hub.api.postgres.ts): the whole sign-in over HTTP, against real Postgres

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

### Owner commands

| Request                        | Who     | Does                                |
| ------------------------------ | ------- | ----------------------------------- |
| `GET /api/people`              | owner   | everyone invited, oldest first      |
| `POST /api/people/invitations` | owner   | invites `{ email }`; 409 when known |
| `GET /api/sessions`            | owner   | every unexpired, unended session    |
| `DELETE /api/sessions/:id`     | owner   | ends that session now               |
| `node main.js invite <email>`  | a shell | invites before anyone can sign in   |

### Running it locally

```bash
docker compose up -d
docker exec tempestas-db psql -U tempestas -c "CREATE DATABASE tempestas_hub"
cp apps/hub/.env.example apps/hub/.env
npx nx build hub && node dist/apps/hub/main.js migrate:run
node dist/apps/hub/main.js invite visitor@example.com
npx nx fake-issuer hub          # an OpenID provider on :7199, no Google needed
node dist/apps/hub/main.js      # the hub on :7100
npx nx serve hub-web            # http://localhost:4300
```

The fake issuer offers four accounts: the owner, an invited visitor, a stranger nobody invited,
and an account whose email is not verified. It only accepts the redirect addresses it was
started with, and the hub only allows plain HTTP to an issuer on this machine.

`npx nx record-hub-walkthroughs web-e2e` records the walkthroughs in
`apps/web-e2e/src/hub-walkthroughs/` against that stack. They have their own folder because
`tools/showcase/walkthrough.sh` records every walkthrough in `src/walkthroughs/` on the controller's
e2e stack, which has no hub.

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

## Pitfalls

- **`openid-client` is an ES module only.** The hub compiles with `module: node20`, which lets the
  CommonJS bundle `require()` it on Node 22. Keep that setting in `apps/hub/tsconfig*.json`.
- **The round-trip target compiles with SWC**, not esbuild, because the API spec boots the real
  `AppModule` and Nest injects by decorator metadata, which esbuild does not emit.

## When to update this file

- A setting is added or changes meaning
- Who may sign in, or what a session allows, changes
- The hub starts to reach a site
