# Hub

## What it is

The hub is the app at `tempestas.app`: the one place to sign in and open the sites you have been
given, read-only. Every release also carries it as the `tempestas-hub` package, which any machine
installs from its apt source ([On a machine of your own](#on-a-machine-of-your-own)). It is two apps in
this monorepo:

- **`apps/hub`**, NestJS with its own PostgreSQL database. It signs people in, keeps their
  sessions, issues the single-use tickets that carry a person to a site's subdomain, and proxies
  that subdomain to the site's leader over the tailnet.
- **`apps/hub-web`**, Angular, with the sign-in page, the sites a person may open, the owner's
  access page and the refusal page.

It reaches a site's leader only to look: through its proxy, `GET` and `HEAD` and the dashboard's
socket, and on its own account, `GET /api/health`: every few minutes for the sites list, when the
owner presses Check again, and before it takes an upgrade. It never talks to a node or the broker.
The proxy is the system's first route from the internet, and
[Safety](../Safety.md#the-hubs-way-in-from-the-internet) says what it allows and refuses.

## Key files

- [../../apps/hub/src/app/config/hub-config.ts](../../apps/hub/src/app/config/hub-config.ts): every setting, and what makes the hub refuse to boot
- [../../apps/hub/src/app/identity/identity-provider.ts](../../apps/hub/src/app/identity/identity-provider.ts): the identity port
- [../../apps/hub/src/app/identity/oidc-identity-provider.ts](../../apps/hub/src/app/identity/oidc-identity-provider.ts): Google, or any OpenID provider, through `openid-client`
- [../../apps/hub/src/app/auth/sign-in.service.ts](../../apps/hub/src/app/auth/sign-in.service.ts): who gets in
- [../../apps/hub/src/app/auth/sessions.service.ts](../../apps/hub/src/app/auth/sessions.service.ts): sessions, refresh rotation and reuse detection
- [../../apps/hub/src/app/tickets/site-tickets.service.ts](../../apps/hub/src/app/tickets/site-tickets.service.ts): hand-off tickets
- [../../apps/hub/src/app/sites/grants.service.ts](../../apps/hub/src/app/sites/grants.service.ts): who may view which site, and the history of every grant and revoke
- [../../apps/hub/src/app/sites/site-hand-off.service.ts](../../apps/hub/src/app/sites/site-hand-off.service.ts): the only way to and through a site's ticket
- [../../apps/hub/src/app/sites/site-health.service.ts](../../apps/hub/src/app/sites/site-health.service.ts): the hub's health read of every leader, and what it keeps
- [../../apps/hub/src/app/sites/sites-feed.ts](../../apps/hub/src/app/sites/sites-feed.ts): the hub's own socket, which pushes each person their sites list
- [../../apps/hub/src/app/system/hub-system.service.ts](../../apps/hub/src/app/system/hub-system.service.ts): what the hub runs and can move to, and the one place an upgrade is asked for
- [../../apps/hub/src/app/system/upgrade-guard.ts](../../apps/hub/src/app/system/upgrade-guard.ts): which sites hold an upgrade up, and why
- [../../apps/hub/src/app/system/upgrade-path.ts](../../apps/hub/src/app/system/upgrade-path.ts): where releases come from and who installs them, as [a machine](../../apps/hub/src/app/system/machine-upgrade-path.ts) or [a container](../../apps/hub/src/app/system/nuwa-upgrade-path.ts) does it
- [../../tools/mark-hub-staged.sh](../../tools/mark-hub-staged.sh): tells every hub in a container that a release is ready to install
- [../../apps/hub/src/app/proxy/viewer-rule.ts](../../apps/hub/src/app/proxy/viewer-rule.ts): the only requests a viewer may send a leader
- [../../apps/hub/src/app/proxy/site-request-handler.ts](../../apps/hub/src/app/proxy/site-request-handler.ts): everything on a site's subdomain, in order
- [../../apps/hub/src/app/proxy/site-access.service.ts](../../apps/hub/src/app/proxy/site-access.service.ts): who may look at a site, checked on every request
- [../../apps/hub/src/app/proxy/site-context.ts](../../apps/hub/src/app/proxy/site-context.ts): what a site's dashboard learns at `/.hub/context`
- [../../apps/web/src/app/core/hub-context.service.ts](../../apps/web/src/app/core/hub-context.service.ts): the dashboard's one question to the hub, and every answer it takes as no hub
- [../../libs/domain/src/lib/hub/hub-contract.ts](../../libs/domain/src/lib/hub/hub-contract.ts): the hub–site contract version and the range the hub serves
- [../../tools/hub-site-check.sh](../../tools/hub-site-check.sh): the hub against the last released dashboard, as the gate runs it
- [../../apps/hub/src/app/proxy/site-connections.service.ts](../../apps/hub/src/app/proxy/site-connections.service.ts): what a revoke closes
- [../../apps/hub/src/testing/fake-leader.ts](../../apps/hub/src/testing/fake-leader.ts): the leader used in specs, local runs and captures, which logs every request
- [../../apps/hub/src/testing/fake-oidc-issuer.ts](../../apps/hub/src/testing/fake-oidc-issuer.ts): the OpenID provider used in tests, walkthroughs and local development
- [../../apps/hub/src/app/hub.api.postgres.ts](../../apps/hub/src/app/hub.api.postgres.ts): the whole sign-in over HTTP, against real Postgres
- [../../infra/hub/src/hub-config.ts](../../infra/hub/src/hub-config.ts): the hub's AWS stacks, as one nuwa config
- [../../infra/hub/src/tailnet.ts](../../infra/hub/src/tailnet.ts): how the host joins the tailnet at first boot
- [../../deploy/hub/nuwa.env](../../deploy/hub/nuwa.env): what a release ships, which secrets it reads, how it migrates
- [../../deploy/hub/docker-compose.yml](../../deploy/hub/docker-compose.yml) and [../../deploy/hub/caddy/Caddyfile](../../deploy/hub/caddy/Caddyfile): the three containers and what Caddy serves
- [../../deploy/hub/smoke-check.sh](../../deploy/hub/smoke-check.sh): what every release checks from outside
- [../../deploy/hub/hub-from-release.Dockerfile](../../deploy/hub/hub-from-release.Dockerfile) and [../../deploy/hub/caddy-from-release.Dockerfile](../../deploy/hub/caddy-from-release.Dockerfile): the two images, from a release's `tempestas-hub` package
- [../../tools/build-hub-images.sh](../../tools/build-hub-images.sh): builds them for a release tag and pushes them to ECR
- [../../deploy/hub/docker-compose.release-requests.yml](../../deploy/hub/docker-compose.release-requests.yml): the release request folders, the hub's alone
- [../../deploy/hub/request-release.sh](../../deploy/hub/request-release.sh), [../../deploy/hub/is-release-staged.sh](../../deploy/hub/is-release-staged.sh) and [../../.github/workflows/hub-deploy.yml](../../.github/workflows/hub-deploy.yml): releasing a staged version, forward or back
- [../../apps/hub/packaging/](../../apps/hub/packaging/): the `tempestas-hub` package's units, install scripts and container entrypoint; [Packages](Packages.md#the-hub) covers it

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
URLs. A site's subdomain gets its own cookie from a single-use ticket instead; see
[Opening a site](#opening-a-site).

### Sessions

- **An access cookie** (15 minutes) names the session, signed with `HUB_SESSION_KEY`. Every
  request also checks that the session is live, so the owner's revoke takes effect at once.
- **A refresh cookie** (14 days) is rotated on every use, and only its hash is stored. A used
  refresh token coming back means it was copied, so the whole session ends, with no grace window
  for a token just rotated. hub-web renews under a Web Lock its tabs share, so two tabs waking at
  once take turns, and the second presents the cookie the first was given.
- **A session expires** when its latest refresh token does, so one abandoned without signing out
  drops off the owner's list after 14 days.
- **A change must come from the hub's own pages.** Every `POST`, `PUT`, `PATCH` and `DELETE` needs
  an `Origin` equal to `HUB_PUBLIC_ORIGIN`, or gets 403 `FOREIGN_ORIGIN`, and only JSON bodies are
  parsed. A site's subdomain is same-site, so its pages could otherwise post with the Lax cookie.
- **All cookies are host-only**, `Secure`, `HttpOnly`, and named `__Host-…`, so a page served from
  a site's subdomain can never set or read them.

### Sites and grants

The hub keeps each site as a slug, which becomes its subdomain, a display name and its leader's
tailnet address. The owner enters each one from a shell. A grant gives one invited person one role
on one site, and the only role is `viewer`: the `site_grants` table refuses any other, as does the
API. Nobody can change anything at a site through the hub; the owner does that over Tailscale directly.

- **Every grant and revoke** writes a line to `site_grant_events`, in the same transaction, with
  who did it and when. Revoking deletes the live grant and any unredeemed ticket for that person
  and site.
- **The sites list** shows the owner every site, to manage it, and anyone else only the sites
  they hold a grant on, read fresh on every request. Each site says whether this person holds a
  viewer grant on it (`hasViewerGrant`), and only those have an **Open** button. The owner's other
  sites carry a note linking to the access page.
- **A ticket** goes only to a person holding a live grant on that site, the owner included, so the
  owner lists every site but opens only those they granted themselves with `grant-viewer`. Anyone
  else gets 403 `SITE_ACCESS_DENIED` and no ticket row is written; an unknown site is 404. Issuing
  holds the grant row `FOR SHARE`, so a revoke at the same moment waits and then deletes the
  ticket.

### Removing a site

For a leader that is retired, or about to be purged and installed as something else. `remove-site`
runs where `add-site` does, and in this order, so the hub stops asking for the leader before its
path there closes:

1. **Remove the site from the hub.**

   ```bash
   sudo tempestas-hub remove-site <slug>                                  # a machine's own hub
   sudo docker exec tempestas-hub-hub-1 node main.js remove-site <slug>   # tempestas.app's host
   ```

   It prints the site and the email of everyone whose access ended. **Keep that output if you may
   need it:** the site's grant history is deleted with it, so nothing in the hub can say afterwards
   who could see the site.

2. **Take its path out of the tailnet policy**, for a hub on the tailnet, as
   [below](#taking-a-site-out-of-the-policy). Until then the hub's host could still reach the leader,
   though the hub no longer asks for it.

In one transaction it deletes the site, every grant on it, their history, its unused tickets and its
last health report. Then:

- **`<slug>.tempestas.app` answers 404**, as a subdomain that was never a site does, whatever cookie
  or ticket the browser still holds. Caddy gets no new certificate for it.
- **A dashboard already open on it closes within 30 seconds.** The command runs in its own process
  and cannot tell the serving hub, so the hub's 30-second sweep closes the connection. No new
  request gets through in the meantime.
- **It leaves a sites list already open at the next health read**, about three minutes at most. A
  page loaded after the removal never shows it.
- **Its last `hubContract` goes too**, so a retired site never holds back
  [the range the hub serves](#the-hubsite-contract).
- **Entering the same name again starts afresh.** Nobody has access until it is granted again.

A name that is not a site, or was already removed, gets `No site is called <slug>` and a failing
exit status, and nothing changes.

If it fails with `deadlock detected`, nothing was removed: run it again. That can happen only when
someone's access to the site is revoked, or a ticket to it is used, at the same moment. Postgres may
fail that request instead, and the removal then goes through and ends the access anyway.

### What each site runs

Every three minutes, and once at start, the serving hub asks each leader `GET /api/health` at its
entered address, with only `Host` and `Accept`, and gives each read five seconds. It keeps one row
per site in `site_health`: whether the last read answered, when it was checked, when the site was
last seen, and from the report the `productVersion`, the `hubContract` (1.0 when the leader names
none) and, from `release`, the newer release its apt source offers. A shell command never reads.

- **One lost answer does not make a site unreachable.** A failed read is tried once more, half a
  second later, and nothing is kept or announced until that second read ends. A site already known to
  be unreachable is asked only once a round.
- **The hub logs why it cannot reach a site**, as `Cannot reach old-barn: timed out`: timed out,
  refused the connection, the connection failed with its error code, answered with a status, the
  answer was too large, or it was not a health report. It logs that once, when the site becomes
  unreachable or the reason changes, and never an address, a cookie or the answer itself.
- **Rounds never overlap**, so a slow older read cannot land on a newer one. An upgrade's own read
  waits for a round under way and then starts a fresh one.
- **Each site on the sites list carries a `status`**: `reachable`, `unreachable` or `unchecked`,
  with what the leader last said. hub-web shows "0.3.0 · 0.4.0 available", "0.4.0 · up to date",
  "0.2.0 · release unknown" for a leader too old to say, "0.4.0 · release unknown" for a v0.4.0
  leader, which reports its contract but not yet its release, "Version not known · release unknown"
  for one with no version, or "Not seen since 23 Dec, 09:00" for a site the last read did not reach,
  with no version, since one from before it went quiet would read as current. A viewer sees it only
  for the sites they hold a grant on, and nothing here offers an upgrade: that is started on the leader
  itself.
- **An answer that is not a 200, not JSON, over 64 KiB, or a contract that is not `major.minor`**
  counts as not reaching the site. A version that could not be a Debian version is dropped.
- **The list is pushed, not polled.** hub-web opens a socket.io connection at `/api/live/`,
  WebSocket only, and gets `hub:sites`, the whole list that person may see, on connect and after
  every read that finds a site reporting something new, or a site entered or removed since the
  last. The hub admits it only from its own origin, with a live session, checks the session again on
  every push, closes it when the session ends, and sends a fresh list when one of that person's
  grants is revoked. A site's subdomain never reaches it: the same path there is the site's, for the
  viewer rule to refuse.
- **A dropped feed never reads as live.** While the socket is down, or has not yet connected, the
  page drops every version line and says the list is not updating, until the hub sends a list.
- **A refused connection, or the hub closing the feed, renews a lapsed session.** A socket that
  drops after the 15-minute access cookie has lapsed is refused on reconnect, and the hub closes the
  feed itself when a push finds the session over. A refused WebSocket looks the same as one a
  network blocked, so on a failed connection hub-web first asks `/api/auth/me` whether the session
  still holds, and renews only when it does not. Either way hub-web refreshes the session once
  and connects again with the new cookie, or connects again to retry when the hub cannot be
  reached to refresh. When the hub will not refresh it, as after signing out in another tab or the
  owner's revoke, or closes the feed again before sending a list, the page says the list has
  stopped updating and the session ended.

| Setting                            | Default | Means                                         |
| ---------------------------------- | ------- | --------------------------------------------- |
| `HUB_SITE_HEALTH_INTERVAL_SECONDS` | `180`   | how often the hub reads every site's health   |
| `HUB_SITE_HEALTH_TIMEOUT_SECONDS`  | `5`     | how long one read may take before it gives up |

| Request                                    | Who       | Does                                       |
| ------------------------------------------ | --------- | ------------------------------------------ |
| `GET /api/sites`                           | signed in | every site for the owner, else the granted |
| `POST /api/sites/:slug/ticket`             | signed in | a ticket and its `enterUrl`, granted only  |
| `GET /api/sites/access`                    | owner     | every site, its viewers and its history    |
| `POST /api/sites/:slug/grants`             | owner     | grants `{ email, role: 'viewer' }`         |
| `DELETE /api/sites/:slug/grants/:personId` | owner     | revokes that person's grant                |

### Opening a site

Each site is served at its own subdomain, `<slug>.tempestas.app`, because the dashboard assumes it
is at the root (`<base href="/">`, `/api`, `/socket.io`). The hub decides the site from the
`Host` header before anything else.

1. **Open** asks for a ticket, and the browser goes to the `enterUrl` it comes with:
   `https://<slug>.tempestas.app/.hub/enter?ticket=…`.
2. There the hub redeems the ticket and checks the grant again in one transaction, then sets
   `__Host-hub_site`, a host-only cookie on that subdomain, and redirects to `/`. A refused ticket
   goes to `/refused?reason=site-link` on the hub instead. The address is never cached and never
   sent on as a referrer.
3. Every later request on the subdomain goes through, in this order: the viewer rule (403
   `VIEWER_READ_ONLY`), the site (404 for a subdomain that is no site), and a live grant and hub
   session for the cookie's person on this site. A page with no such access is sent to
   `/refused?reason=site-access`; the dashboard's own requests get 403 `SITE_ACCESS_DENIED`. Only
   then does the hub open a connection to the leader, at the site's address on port 7000.

### Back to the hub, and across to another site

Through the hub, a site's dashboard names its site in the side menu, links **All sites** back to
`https://tempestas.app/sites`, and lists the person's other sites when there is more than one. It
finds out by asking `GET /.hub/context` once at startup:

| Answered by  | When                                          | Body                                                                                                 |
| ------------ | --------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| the hub, 200 | a live viewer, after the same check as above  | `{ site: { slug, displayName }, allSitesAddress, otherSites: [{ slug, displayName, openAddress }] }` |
| the hub, 403 | signed out, revoked, or another site's cookie | `SITE_ACCESS_DENIED`                                                                                 |
| the hub, 404 | any other `/.hub/` path, or `HEAD`            | `NOT_FOUND`                                                                                          |
| the hub, 403 | `POST` or any other change                    | `VIEWER_READ_ONLY`, from the viewer rule before anything else                                        |
| the leader   | on the LAN or over Tailscale, with no hub     | its own page, or a 404                                                                               |

`otherSites` holds only the sites the person holds a live grant on, this one left out, read afresh
on each request and sent `no-store`. The dashboard takes anything but that JSON as no hub and shows
nothing new, so the leader never learns the hub exists and the hub never rewrites its pages.

Each other site links to `https://tempestas.app/sites/<slug>/open`, a hub-web page that asks for a
ticket as **Open** does and replaces itself with the site's `enterUrl`, so Back returns to the
dashboard the person came from. A refused ticket lands on `/refused?reason=site-link`. No request
crosses origins, and no cookie rule is relaxed.

A revoke, the owner ending a session, or a sign-out closes that person's open sockets and
in-flight polls on the site at once. The cookie lasts 12 hours, after which the person opens the
site from the hub again.

Caddy asks `GET /internal/tls-allowed?domain=<host>` before getting a subdomain's certificate,
and the hub answers 200 only for an entered site. The path sits outside `/api`, which is all Caddy
passes on from the hub's own address, and a request to any name under the sites, a valid site or
not, is answered by the site handler, never by the hub's own routes.

| Setting           | Default             | Means                                                           |
| ----------------- | ------------------- | --------------------------------------------------------------- |
| `HUB_SITE_ORIGIN` | `HUB_PUBLIC_ORIGIN` | sites are `<slug>.<its host>`, with its scheme and port         |
| `HUB_LEADER_PORT` | `7000`              | the port the hub reaches each leader on, at its entered address |

### The hub–site contract

The hub and each site are upgraded separately, each when its owner chooses, so for days or weeks a
hub and a site can run different releases, in either order. What the two sides share is a
contract, versioned `major.minor` like the [MQTT contract](MQTT%20Contract.md#versions), and
declared once in
[../../libs/domain/src/lib/hub/hub-contract.ts](../../libs/domain/src/lib/hub/hub-contract.ts).

It covers three things:

- **The leader's socket at `/socket.io/`**, which the hub passes on.
- **The `/.hub/*` paths the dashboard asks for**, which the hub answers itself.
- **The fields of the leader's `/api/health` that the hub reads.**

The leader's other paths stay outside it. The proxy passes them on without knowing them, so
they change with the leader and its dashboard together.

| Minor | Added                                                                                               |
| ----- | --------------------------------------------------------------------------------------------------- |
| 1.0   | The socket, passed on. Every release before the contract was numbered                               |
| 1.1   | `/.hub/context`, `hubContract` in the leader's health report, and later an optional `release` there |

**`release` is optional within 1.1.** Leaders send it from the release after v0.4.0; v0.4.0 reports
`hubContract` 1.1 without it. The hub reads `release.available.version` and
`release.isNewerAvailable` when they are there, and a report without them reads as "release
unknown", never as up to date, so it needed no new minor.

**The leader reports the contract it speaks** as `hubContract` in `GET /api/health`, beside
`productVersion`. A leader that reports none is on 1.0.

**The hub declares the range it serves**, from `HUB_OLDEST_SERVED_MINOR` to
`HUB_CONTRACT_MINOR`, and prints it from its build with no database or settings:

```bash
node dist/apps/hub/main.js contract-range   # {"major":1,"oldestMinor":0,"newestMinor":1}
```

A site on a minor newer than the hub's is still served: its dashboard does without what the hub
lacks. The hub keeps each site's last reported `hubContract` ([What each site runs](#what-each-site-runs)),
and `GET /api/sites` carries it. Nothing reads the range against it yet: the plan is for a hub
upgrade to be refused when it would drop a minor that a site still reports.

The rules:

- **A change adds before it removes.** The hub keeps answering every minor a site still reports.
  The dashboard checks that a hub feature is there before using it, as it does with
  `/.hub/context`, and takes any other answer as no hub.
- **The hub drops an older minor only once no site reports it.** Each site's `status.hubContract`
  in `GET /api/sites` says what it last reported; a site not seen for a while may still be on an
  older one. Raising `HUB_OLDEST_SERVED_MINOR` is that drop.
- **A PR that touches both sides says when each part reaches people** under `## After merge`: the
  hub's part once its owner upgrades it to the release, a site's once it runs that release.

**The gate checks the hub against the last released dashboard.** The Gate workflow's
`hub-with-released-dashboard` job runs `tools/hub-site-check.sh`. It takes the dashboard out of the
newest release's `tempestas-server` package, serves it from the fake leader, and runs the specs in
`apps/web-e2e/src/hub-sites/` against this checkout's hub. Those specs open a site, wait for
readings over its socket, check the site context when the dashboard asks for it, and lose the site
on revoke. A hub change that removes something that dashboard uses fails before merge. The job
runs them against this checkout's dashboard too, so a dashboard change the specs rely on fails
there, not later on every PR once it is released.

```bash
tools/hub-site-check.sh                       # the newest release's dashboard
tools/hub-site-check.sh --against v0.3.0      # a given release's
tools/hub-site-check.sh --against checkout    # this checkout's, built here
```

It needs the dev database container and `gh` signed in, or `GH_TOKEN` set.

### The System page

The hub's owner upgrades it from **System**, linked from the sites page at `/system`. It shows the
running version, the release on offer with its notes, one Upgrade button that asks again before it
acts, the upgrade's progress and how the last one ended. The hub pushes all of it over its own
socket, and only to the owner's connections; the page follows an upgrade through the hub's restart
and through a session it has to renew.

**Only the owner.** Every endpoint answers 401 signed out and 403 to an invited person, and the
three that act also answer 403 to a page that is not the hub's own, a site's subdomain included:

| Endpoint                       | Answers                                                                            |
| ------------------------------ | ---------------------------------------------------------------------------------- |
| `GET /api/system/release`      | what the page shows: `upgrader`, `release`, `blockers`, `siteCheck` and `caution`  |
| `POST /api/system/upgrade`     | 202 once a request for `{ "release": "0.6.0" }` is left, or why it was not         |
| `POST /api/system/check-sites` | 202 once every site has been read again, or at once when they only just were       |
| `POST /api/system/sync-now`    | 202 once the machine's mirror is asked to sync; 503 in a container, which has none |

**An upgrade never locks a site out.** A release says which contracts its hub serves
([above](#the-hubsite-contract)), and the hub reads that range only from the release's
signature-checked index. The button is off, and the page names every reason, while:

- a site reports a contract the release does not serve: "0.6.0 drops hub contract 1.0, and Old barn
  still reports 1.0: upgrade Old barn first." A leader too old to report one counts as 1.0;
- the hub cannot reach a site, or has not read it yet, so nobody can tell;
- the release does not say which contracts it serves, and the hub has a site.

**Check again** stands beside those reasons while one of them is about a site, with the time that
site was last checked, or the longest ago when several are in the way. It reads every site at once
and pushes what it found to the owner, so a site that is back stops holding the upgrade up without
waiting for the next round. It cannot flood a site: a press during a round joins it, and for
three seconds after a check that a press started, another press asks no site, whichever of the
owner's tabs it comes from. If that check failed, the press fails the same way. Joining a round the
hub started itself does not begin those three seconds, because that round may have asked a site just
before it came back.

The press on Upgrade checks for itself, whatever Check again last found: the hub reads every site's
health afresh before it leaves the request, and answers 409 `UPGRADE_BLOCKED_BY_SITES` with the same
words. It takes only the release on offer, so going back is done from a shell. A site that is gone
for good holds every upgrade up until it is removed with `remove-site` ([below](#owner-commands)).

**A leader's own System page does not make this check.** On a machine that has both, pressing Upgrade
there moves the hub too, whatever its sites report, so upgrade such a machine from the hub's page.

Where the releases come from, and who installs them, is `HUB_UPGRADER`:

|                    | `tempestas-upgrade`, the default                                | `nuwa`                                                             |
| ------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------ |
| The hub runs       | from its package, on a machine                                  | in a container, as on tempestas.app                                |
| Set by             | nothing                                                         | `deploy/hub/docker-compose.release-requests.yml`, in each release  |
| Reads releases     | from the machine's apt source, as a leader does                 | from the project's newest final GitHub Release, every five minutes |
| Leaves a request   | `<id> release 0.6.0`, for [tempestas-upgrade](Upgrades.md)      | `v0.6.0`, for nuwa on the host                                     |
| What else restarts | every tempestas package on the machine moves to the release too | nothing: the hub, Caddy and its database, on their own host        |

- **Both check the signature.** `gpgv` checks the release's `InRelease` against the release key, and
  that file vouches for `Packages`. The hub's image carries `gpgv` and the key for this alone.
- **In a container, a release is offered only once the host can install it.** The hub has no access
  to AWS, so the `Release` workflow adds `hub-staged.txt` to the GitHub Release after it has
  pushed the images and staged the version. Until then the page says the release is not ready.
  Someone who could forge that file could only have nuwa refuse a version never staged. Only a
  final release is ever offered: a release candidate, such as `v0.6.0-rc.1`, never shows here.
- **nuwa's status carries no request id**, so the hub takes an outcome as this press's only when it
  is newer than the press.
- **A request nobody takes is taken back.** The watcher takes one within a second. If it is stopped,
  the hub removes its own request after 90 seconds, the page says so and what to check, and Upgrade
  can be pressed again. Left there, it would install whenever the watcher came back, on a site
  check long out of date. A request someone else left, such as `hub-deploy.yml`'s, is not the
  hub's to remove.
- **On a controller that also runs a hub**, the upgrade restarts its server too, so the hub keeps the
  controller's own guard: it reads the devices of the controller on the same machine and refuses while
  a light is on, or when the controller does not answer. The page warns that relays go to their
  fail-safe levels. See [Safety](../Safety.md#an-upgrade-asked-for-by-the-hub).

A stand-in can move what it reads: `HUB_LATEST_RELEASE_URL`, `HUB_RELEASE_REQUESTS`,
`HUB_RELEASE_STATUS_FILE`, `HUB_LOCAL_CONTROLLER_URL` (`http://127.0.0.1:7000`), and the
`TEMPESTAS_*` settings a leader has ([Upgrades](Upgrades.md)).

### Owner commands

| Request                                                        | Who     | Does                                   |
| -------------------------------------------------------------- | ------- | -------------------------------------- |
| `GET /api/people`                                              | owner   | everyone invited, oldest first         |
| `POST /api/people/invitations`                                 | owner   | invites `{ email }`; 409 when known    |
| `GET /api/sessions`                                            | owner   | every unexpired, unended session       |
| `DELETE /api/sessions/:id`                                     | owner   | ends that session now                  |
| `node main.js invite <email>`                                  | a shell | invites before anyone can sign in      |
| `node main.js add-site <slug> <leader address> <display name>` | a shell | enters a site                          |
| `node main.js remove-site <slug>`                              | a shell | removes a site and all access to it    |
| `node main.js grant-viewer <slug> <email>`                     | a shell | grants viewer, recorded as the owner's |

### Running it locally

```bash
docker compose up -d
docker exec tempestas-db psql -U tempestas -c "CREATE DATABASE tempestas_hub"
cp apps/hub/.env.example apps/hub/.env
npx nx build hub && node dist/apps/hub/main.js migrate:run
tools/seed-hub-development.sh   # five made-up sites, invites, viewer on one for the visitor
npx nx fake-issuer hub          # an OpenID provider on :7199, no Google needed
npx nx build web                # optional: the fake leaders then serve the real dashboard
FAKE_LEADER_SITES=seeded npx nx fake-leader hub   # a leader for each seeded site, on :7300
node dist/apps/hub/main.js      # the hub on :7100, and each site at http://<slug>.localhost:7100
npx nx serve hub-web            # http://localhost:4300
```

The fake leader answers the dashboard's requests with one empty greenhouse, pushes a reading over
its socket every three seconds, answers `/api/health` with the version and release it is given,
and prints every request it receives, so a refused change can be seen not to arrive. The seed
enters six made-up sites, each at its own loopback address on the port `HUB_LEADER_PORT` names,
as [seeded-leaders.ts](../../apps/hub/src/testing/seeded-leaders.ts) lists them: North and South
greenhouse a release behind, East greenhouse up to date, Old barn too old to report its contract,
West greenhouse on 0.4.0, which reports its contract but not its release, and Far field, whose
address answers nothing and whose last sighting the seed writes itself. The addresses past
`127.0.0.1` need Linux, which answers on all of `127.0.0.0/8`. With `FAKE_LEADER_CONTROL_PORT` set,
the fake leaders also listen there for `PUT /leaders/<slug>/health` with the changes, and
`POST /leaders/<slug>/stop` or `/start`, which is how a walkthrough moves a site to a new release
or takes it offline while the page watches.

The fake issuer offers five accounts: the owner, an invited visitor, an invited newcomer, a
stranger nobody invited, and an account whose email is not verified. The seed invites the visitor
and the newcomer; `--without-grants` leaves the visitor with no grant, as the grants walkthrough
expects. It only accepts the redirect addresses it was
started with, and the hub only allows plain HTTP to an issuer on this machine.

### On a machine of your own

`sudo apt install tempestas-hub` puts a hub on any machine, beside a controller or on its own, as
[Packages](Packages.md#the-hub) describes. It serves the LAN and the tailnet on port 7100 and
serves hub-web's pages itself, so it needs nothing from AWS and no web server in front of it.

Every rule above still holds there, and they decide where sign-in works:

- **`HUB_PUBLIC_ORIGIN` must be https anywhere but `localhost`**, and every cookie is `__Host-…`
  and `Secure`, which a browser keeps over plain http only on `localhost`. Google, too, accepts a
  plain-http callback on `localhost` alone.
- So the package sets `HUB_PUBLIC_ORIGIN=http://localhost:7100`, and **people sign in at
  `http://localhost:7100`**: on that machine itself, or from another one through
  `ssh -L 7100:127.0.0.1:7100 <machine>`. Add `http://localhost:7100/api/auth/callback` to the Google
  client's redirect URIs ([Setting up Google](#setting-up-google)).
- **Each site opens at `http://<slug>.localhost:7100`**, which browsers send to the same tunnel. A
  site on the machine's own controller is entered at `127.0.0.1`.
- From any other LAN or tailnet address the pages load, but signing in is refused.

Signing in at the machine's own address is not built: it needs https on the tailnet, where Tailscale
gives no certificate for a site's subdomain, or cookie rules relaxed for the LAN. Public access
stays with tempestas.app.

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
examples and `tools/hub-e2e-stack.sh` for walkthroughs. Both start the seeded fake leaders and
read their health every two seconds; the walkthrough stack also builds the dashboard for them to
serve, serves each site at `http://<slug>.localhost:<hub port>`, so a walkthrough can open a site
through the hub, and hands Playwright the fake leaders' control as `HUB_FAKE_LEADER_CONTROL_URL`
and the hub's shell commands as `HUB_COMMAND_FILE`. Its hub runs release 0.5.0 on a stand-in host, `tools/lib/stand-in-hub-host.mjs`, which starts as
tempestas.app's and becomes a machine of its own, or starts again with a longer health interval,
when a walkthrough asks; a stand-in source offers 0.6.0, signed
with a throwaway key and no longer serving contract 1.0. The walkthroughs live in
`apps/web-e2e/src/hub-walkthroughs/`, apart from the controller's, since they record on that
stack; `npx nx record-hub-walkthroughs web-e2e` runs them with no player. How the captures work is
in [Showcase](../Showcase.md).

A hub on a machine of your own records against the real machine instead, through an SSH tunnel and
with the owner's real Google sign-in: `tools/demo-machine/record-through-hub-tunnel.sh taldain hub-on-taldain`, as
[Showcase](../Showcase.md#a-hub-demo-through-a-tunnel) describes.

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

On the host, Docker Compose runs three containers from `deploy/hub/`. Both images are built from
the release's signed `tempestas-hub` package, never from source, so tempestas.app runs byte for
byte what a machine on the LAN installs:

- **`caddy`**: `deploy/hub/caddy-from-release.Dockerfile`, Caddy with `hub-web`'s files taken out
  of the package as static files. It serves them, sends `/api/*` to the hub, and gets the
  certificate from Let's Encrypt on the first request. Every site's subdomain goes to the hub
  whole, with a certificate got on demand once the hub says the site exists. There is no
  server-side rendering, since nothing here is for search engines.
- **`hub`**: `deploy/hub/hub-from-release.Dockerfile`, Debian trixie with
  `apt-get install tempestas-hub=<version>`, with Google as its issuer. It runs as uid 10001, the
  only user who may ask the host for a release.
- **`postgres`**: Postgres 17, the hub's own database.

`TempestasHubFoundation` also holds a wildcard record, `*.tempestas.app`, pointing at the same
address, so every site's subdomain reaches Caddy. A subdomain that is no site gets no certificate,
since the hub's answer to Caddy's ask is no.

### Releasing and rolling back

nuwa runs the hub with `RELEASE_ON=request`: a release tag builds and stages a version, and it goes
live only when someone asks for it.

- **A merge to `main` builds and deploys nothing.** Neither workflow has a trigger on a push to a
  branch.
- **A release tag builds and stages.** Once the `Release` workflow has signed and published the
  tag's packages, its `hub images from the release` job runs `tools/build-hub-images.sh` on an
  arm64 runner. It downloads the published release's `Packages`, `InRelease` and arm64
  `tempestas-hub` package, serves them as an apt source checked against the release key, builds
  both images from it and pushes them to ECR tagged with the version, such as `v0.5.0`. ECR's tags
  are immutable, so an image already there is never built again. Then `stage the hub release` calls
  nuwa's workflow with the version, which sends the tag's release files and host scripts to the
  host as `/opt/tempestas-hub/releases/<version>` and releases nothing. Last,
  `mark the hub release as staged` adds `hub-staged.txt` to the GitHub Release, and the hub offers
  the version to its owner within five minutes.
- **Its owner puts it live from [the System page](#the-system-page)**, by pressing Upgrade.
- **A version goes live when asked for.** The hub's container may write one line naming a version to
  `/run/nuwa/release-request/version`, and read how it went in
  `/run/nuwa/release-status/status.json`, which is what the System page does. A
  path unit on the host takes the request and runs the usual release: it backs the database up,
  migrates, waits for every container to be healthy, and puts the previous version back by itself
  when they are not. A request for a version never staged, or whose images are not all in ECR, is
  refused and the running version is left alone.
- **From the command line**, as for going back or when the hub is down, ask for a staged version, forward or back:

  ```bash
  gh workflow run hub-deploy.yml -f version=v0.5.0
  ```

  It refuses a version that is not a published release carrying `tempestas-hub`, or whose own
  `deploy/hub/nuwa.env` does not release on request. It stages the version only when the host has
  no `releases/<version>`, as on a replaced host, checking with `deploy/hub/is-release-staged.sh`.
  Then it writes the request over SSM with `deploy/hub/request-release.sh`, waits for nuwa's status
  and runs `deploy/hub/smoke-check.sh`. It fails unless the status ends `released`. The schema
  stays where it is on a rollback, which is safe as long as migrations expand before they contract.

- **Staging puts that tag's nuwa host scripts on the host.** Staging installs the request handler,
  the backup scripts and the systemd units from the nuwa the tag pins, replacing whatever is there.
  So staging an older tag that pins an older nuwa, such as rolling back to it on a replaced host,
  downgrades them, and every later request runs on them until a newer tag is staged again.

- **Of the containers, only the hub can ask.** The request folder is the hub's to write and the
  status folder is read-only to it; no other container sees either, and the hub sees nothing else of
  the host. `infra/hub/src/release-request-mounts.spec.ts` renders the production compose files as
  nuwa does and fails the gate if that changes. nuwa checks only a request's form, one line naming a
  staged version; who may press the button is the hub's to decide.

- **Before pushing a change to `deploy/hub/`**, run the release on this machine. It builds both
  images from a `tempestas-hub` package, as a release does, building the package first when none
  is given, runs the compose file and Caddyfile with throwaway secrets and a fake leader, enters a
  made-up site, opens it as a viewer through the ticket and the wildcard block, and runs the same
  smoke check against them. It checks the fake leader's log: the viewer's reads arrived, and the
  refused `POST /api/devices/1/on` did not. It ends by removing the site: its address answers 404 to
  the viewer's old cookie, a second made-up site still opens for its own viewer, and removing the
  site again, or one that never was, is refused and changes nothing.

  ```bash
  npx nx install hub-infra
  deploy/hub/run-locally.sh                         # or give it dist/packages/tempestas-hub_<version>_amd64.deb
  ```

- **Check a site live** with the same smoke check, from this machine. `SMOKE_SITE_SLUG` adds the
  checks of that site's subdomain: a page with no session goes back to the hub, and a `POST` gets 403. `SMOKE_SITE_COOKIE`, a viewer's `__Host-hub_site=…` cookie copied from the browser after
  opening the site, adds what a viewer may do: an API read and a polling handshake pass, and the
  `POST` still gets 403, as does a `GET` with the same `POST` hidden in its chunked body. The check
  never prints the cookie.

  ```bash
  read -rsp 'Site cookie: ' SMOKE_SITE_COOKIE && echo && export SMOKE_SITE_COOKIE
  SITE_DOMAIN=tempestas.app HOST_PUBLIC_IP=<the Elastic IP> SMOKE_SITE_SLUG=taldain \
    SMOKE_CHECK_HELPERS=infra/hub/node_modules/nuwa/host/smoke-check-helpers.sh deploy/hub/smoke-check.sh
  ```

- **A change to `infra/hub/`** is deployed by hand, after reading the diff:

  ```bash
  AWS_PROFILE=wayfinder npx nx diff hub-infra
  cd infra/hub && AWS_PROFILE=wayfinder npx cdk deploy <stack>
  ```

- **A shell on the host**: `aws ssm start-session --target <InstanceId>`, where the `InstanceId`
  is the output of `TempestasHubHost`. The release lives in `/opt/tempestas-hub`; run compose
  from there, as `docker compose ps`.

nuwa is pinned to one tag, `v0.2.0`, in `infra/hub/package.json` and in every workflow that calls
its `deploy.yml`: `hub-deploy.yml` and `release.yml`. Move them together, as nuwa's
`docs/Versioning.md` says, since the host scripts a release runs come from the package; read the
release notes and expect only what they announce in `npx nx diff hub-infra`.

### The tailnet

At first boot the host installs Tailscale and joins the tailnet as `tag:hub`. It reads a Tailscale
OAuth client secret from SSM into a root-only file under `/run`, with the boot log's tracing off,
passes it as `--auth-key=file:`, and deletes it. An unreadable or empty secret stops the boot
rather than leaving Tailscale waiting for a login. Funnel and Tailscale SSH stay off.

No container can read that secret: the host's metadata service answers one network hop only, so
the instance role, and every secret it may read, is out of reach of the hub and Caddy.

The hub's container reaches a leader at the tailnet address the owner entered for its site. Its
traffic leaves Docker's bridge, is masqueraded by the host and goes out through the host's
`tailscale0`, so it reaches the tailnet as the host, `tag:hub`. The host keeps the VPC's resolver
(`--accept-dns=false`), so a site's leader address must be its tailnet IP, not a MagicDNS name.
The tailnet policy keeps what the hub can reach to one port on the leader, and lets nothing reach
it. That holds only when no rule lets
everyone reach everything, so the policy file must keep neither default allow-all: the
`{ "src": ["*"], "dst": ["*"], "ip": ["*"] }` grant, nor, in an older tailnet, the
`{ "action": "accept", "src": ["*"], "dst": ["*:*"] }` entry under `"acls"`. Replace them with the
grants your own devices and the greenhouse machines need, none of which may have `*` as its source or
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
    // Your own devices and the greenhouse machines, among themselves; adjust to what they need.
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

#### Taking a site out of the policy

Each site the hub serves has its own alias under `hosts`, its own `tag:hub` grant to `tcp:7000`,
and its `:7000` in the hub's test. Once `remove-site` has run, make these three changes to the
policy in one save, here for a site whose alias is `<slug>`:

```diff
   "hosts": {
     "leader": "<the leader's tailnet IP>",
     "<slug>": "<the retired leader's tailnet IP>",
   },
   "grants": [
     { "src": ["tag:hub"], "dst": ["leader"], "ip": ["tcp:7000"] },
-    { "src": ["tag:hub"], "dst": ["<slug>"], "ip": ["tcp:7000"] },
   ],
   "tests": [
     {
       "src": "tag:hub",
-      "accept": ["leader:7000", "<slug>:7000"],
-      "deny": ["leader:22", "leader:1883", "leader:5432", "<slug>:22"],
+      "accept": ["leader:7000"],
+      "deny": ["leader:22", "leader:1883", "leader:5432", "<slug>:22", "<slug>:7000"],
     },
   ],
```

If one grant lists both leaders in `dst`, take only `<slug>` out of it. **Keep the alias under `hosts`
while the test names it**: Tailscale refuses a policy whose test names a host it does not know. The
test then refuses any later change that would give the hub its path back. When the retired leader
leaves the tailnet or its address changes, take out the alias and its test entries together.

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
7. **Connect GitHub**: a `hub-production` environment that accepts `main` and `v*` tags, with its
   `AWS_DEPLOY_ROLE_ARN` variable set to the foundation's `DeployRoleArn` output. The tag rule lets
   a release tag build and stage; `main` lets the by-hand release run:

   ```bash
   gh api -X POST repos/gregunderwood/tempestas/environments/hub-production/deployment-branch-policies \
     -f name='v*' -f type=tag
   ```

8. **Release the first version from a shell on the host**, once a tag has staged it, since no hub
   is running yet to ask for it. After that, `gh workflow run hub-deploy.yml -f version=<tag>`:

   ```bash
   sudo sh -c 'cd /var/lib/tempestas-hub/release-request && echo v0.5.0 >version.next && mv version.next version'
   cat /var/lib/tempestas-hub/release-status/status.json
   ```

   On a host moving from a commit's images to the first release, first note the serving commit
   with `sed -n 's/^IMAGE_TAG=//p' /opt/tempestas-hub/.env`. If the status ends `failed` and the
   site is down, put that commit back with the by-hand deploy from before releases, dispatched
   from the last tag that still has it: `gh workflow run hub-deploy.yml --ref v0.4.0 -f sha=<that commit>`.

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
- What the System page checks before an upgrade, where it reads releases, or who installs them
- What the hub sends to a site, or how it decides who may look at one
- Anything the host runs, how it is deployed or rolled back, or what it may reach on the tailnet
