# Showcase

## What it is

A PR's showcase is the evidence that tells its story to developers and product owners: what hurt
before, what changes, and why it can be trusted. It is decided when the issue starts, not when the
PR opens, so the implementation can build what the evidence needs, such as a stubbed follower
state the fake driver cannot reach. Left to the end, such a state has to be shot from stubs made by
hand.

Four pieces make a showcase, each run by a skill:

1. **Plan**, when the issue starts: [`plan-showcase`](../.claude/skills/plan-showcase/SKILL.md)
   posts one plan comment on the issue.
2. **Capture**, before review: [`open-pr`](../.claude/skills/open-pr/SKILL.md) runs the tool for
   each planned item, which posts it on the PR. A planned item that was not captured is named in
   the PR body with the reason.
3. **Review**: [`review-round`](../.claude/skills/review-round/SKILL.md) checks the evidence
   against the plan. Missing planned evidence is important, and evidence that shows wrong
   behaviour is blocking. The reviewer may add items to the plan.
4. **Present**, after review: [`present`](../.claude/skills/present/SKILL.md) builds a deck from
   the plan and the evidence, publishes it to the PR's media folder, and posts its link on the PR. See [Presenting a
   PR](#presenting-a-pr). The same storyboard also renders to [a reel that plays by
   itself](#a-reel-that-plays-by-itself).

## Key files

- [../.claude/skills/plan-showcase/SKILL.md](../.claude/skills/plan-showcase/SKILL.md) — how to decide an issue's evidence and post the plan
- [../tools/showcase/plan-comment.mjs](../tools/showcase/plan-comment.mjs) — checks, renders, posts and reads a plan
- [../tools/showcase/showcase-plan.mjs](../tools/showcase/showcase-plan.mjs) — parses, validates and renders a plan; import it rather than parsing the comment again
- [../tools/showcase/api-capture.sh](../tools/showcase/api-capture.sh) — runs the plan's API requests at the merge-base and at head, and posts them
- [../tools/showcase/api-examples.mjs](../tools/showcase/api-examples.mjs) — resolves braces, redacts secrets, picks the `ApiErrorCode` and renders the comment
- [../tools/showcase/walkthrough.sh](../tools/showcase/walkthrough.sh) — records the paced walkthroughs, and posts them with a player; or records demos on a dev box, posting nothing
- [../tools/showcase/recording-rules.mjs](../tools/showcase/recording-rules.mjs) — which hosts a recording may reach, for the terminal sessions and the demos; [../tools/showcase/check-box.mjs](../tools/showcase/check-box.mjs) checks a demo's box
- [../tools/pr-video.sh](../tools/pr-video.sh) — records the stack specs, and posts them with a player
- [../tools/lib/stack-lock.sh](../tools/lib/stack-lock.sh) — makes each capture tool wait its turn for its stack, and names the run it waits for
- [../tools/showcase/red-green.sh](../tools/showcase/red-green.sh) — runs the plan's regression specs at the merge-base and at head, and posts the proof
- [../tools/showcase/red-green-proof.mjs](../tools/showcase/red-green-proof.mjs) — reads Vitest's report, judges each spec and renders the comment
- [../tools/showcase/scenarios.sh](../tools/showcase/scenarios.sh) — plays the plan's sandbox scenarios at the merge-base and at head, and posts the comparison
- [../tools/showcase/scenario-comparison.mjs](../tools/showcase/scenario-comparison.mjs) — reads each side's `run.json` into runtime and time in range, judges each scenario and renders the comment
- [../tools/showcase/terminal.sh](../tools/showcase/terminal.sh) — records one command's session for a plan's `terminal` item, and posts it with a player
- [../tools/showcase/terminal-session.mjs](../tools/showcase/terminal-session.mjs) — turns script(1)'s logs into a masked asciicast, refuses real hosts, and renders the Terminal comment
- [../tools/showcase/typed-session.mjs](../tools/showcase/typed-session.mjs) — plays a typed session's step script into a pty, on the dev box or locally, for `terminal.sh` to record
- [../tools/showcase/typed-steps.mjs](../tools/showcase/typed-steps.mjs) — reads a step script; [../tools/showcase/typed-sessions/](../tools/showcase/typed-sessions/) holds the example
- [../tools/showcase/terminal-screen.mjs](../tools/showcase/terminal-screen.mjs) — the small terminal screen that draws each frame and writes the transcript
- [../tools/showcase/terminal-render.mjs](../tools/showcase/terminal-render.mjs) — draws the frames in Chrome and encodes them with the reel's settings
- [../tools/showcase/showcase-manifest.mjs](../tools/showcase/showcase-manifest.mjs) — adds or replaces a tool's items in the PR's manifest
- [../tools/showcase/known-routes.mjs](../tools/showcase/known-routes.mjs) — the web pages and API routes this checkout has, for the plan's check
- [../.claude/skills/present/SKILL.md](../.claude/skills/present/SKILL.md) — how to build, narrate and publish a PR's deck
- [../tools/showcase/present.sh](../tools/showcase/present.sh) — checks review has ended, then writes the storyboard and the deck page; publishes the deck and posts the Presentation comment
- [../tools/showcase/storyboard.mjs](../tools/showcase/storyboard.mjs) — turns the plan, the evidence, the PR body and the review rounds into scenes, and judges what is stale
- [../tools/showcase/narration.mjs](../tools/showcase/narration.mjs) — applies the presenter's `narration.json` to the storyboard by scene id, for the deck and the reel
- [../tools/showcase/deck.mjs](../tools/showcase/deck.mjs) — renders the storyboard into the deck's slides and `deck.css`
- [../tools/showcase/deck-player.mjs](../tools/showcase/deck-player.mjs) — the deck page: one slide at a time, keys, swipe, notes, print, and the narration's Listen and Play all
- [../tools/showcase/narration-audio.mjs](../tools/showcase/narration-audio.mjs) — voices each slide's narration with Amazon Polly, reusing a clip whose words have not changed; the voice is set here
- [../tools/showcase/evidence-comments.mjs](../tools/showcase/evidence-comments.mjs) — reads the evidence back from the PR's marked comments when this checkout has no manifest
- [../tools/showcase/review-rounds.mjs](../tools/showcase/review-rounds.mjs) — reads the `Review round N`, `Round N addressed` and `Nits addressed` comments
- [../tools/showcase/reel.sh](../tools/showcase/reel.sh) — renders the storyboard into a reel, uploads it with a player and posts the Reel comment
- [../tools/showcase/reel-plan.mjs](../tools/showcase/reel-plan.mjs) — picks the reel's scenes and times each one to be read, inside two minutes
- [../tools/showcase/reel-cards.mjs](../tools/showcase/reel-cards.mjs) — what each card says, and the HTML it is shot from
- [../tools/showcase/reel-filters.mjs](../tools/showcase/reel-filters.mjs) — the ffmpeg command lines: card holds, the pan and wipe, the clip, the join
- [../tools/showcase/video-encoding.mjs](../tools/showcase/video-encoding.mjs) — the frame size, rate and H.264 settings the walkthroughs and the reel share

## Evidence kinds

The signal in the issue decides the evidence. One change can raise several signals, and each gets
its own item.

| Signal in the issue                   | Evidence                                                                              | `kind`                |
| ------------------------------------- | ------------------------------------------------------------------------------------- | --------------------- |
| A page shows something new            | Before and after screenshots at desktop and phone                                     | `screenshots`         |
| The user does something               | A paced walkthrough                                                                   | `walkthrough`         |
| A REST endpoint is new or changed     | API examples: the happy path and each `ApiErrorCode`                                  | `api-examples`        |
| Socket or MQTT changes                | An event timeline captured during the walkthrough, and the topic, retain and QoS diff | `event-timeline`      |
| A bug fix                             | A red-green proof: the regression spec fails at the merge-base and passes at head     | `red-green`           |
| A rule or control change              | A scenario comparison: the same scenarios on the base and the branch                  | `scenario-comparison` |
| Anything touching relays or failsafes | A safety scene, always: the invariant, plus the test or bench run that proves it      | `safety`              |
| Reports or charts                     | Screenshots with seeded history                                                       | `screenshots`         |
| Agent, install or command-line work   | A terminal session                                                                    | `terminal`            |
| Docs or refactor only                 | No showcase                                                                           | none                  |

## The plan

`plan-showcase` posts one comment on the issue. It starts with the marker `<!-- showcase-plan -->`,
then the readable sections (the story, the evidence table, what to capture now, the build
obligations), then a fenced block tagged `json showcase-plan` holding:

```json
{
  "version": 1,
  "issue": 244,
  "audience": "developers and product owners",
  "noShowcase": false,
  "story": { "before": "…pain before…", "change": "…what changes…", "why": "…why it matters…" },
  "evidence": [
    {
      "id": "kebab-case-id",
      "kind": "screenshots | walkthrough | api-examples | red-green | event-timeline | scenario-comparison | safety | terminal",
      "proves": "one sentence",
      "setup": "what state it needs, or empty",
      "capture": "pre-review | now",
      "details": {}
    }
  ],
  "buildObligations": ["one sentence each"]
}
```

`details` depends on the kind:

| `kind`                | `details`                                                                                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `screenshots`         | `{ "pages": ["nodes/sim-pi", "reports=reports/runtime"], "mode": "before-after \| after-only", "history": false }`, the `tools/pr-screenshots.sh` arguments |
| `walkthrough`         | `{ "script": "apps/web-e2e/src/walkthroughs/<name>.walk.ts" }`                                                                                              |
| `api-examples`        | `{ "requests": [{ "name": "…", "method": "GET\|POST\|PUT\|PATCH\|DELETE", "path": "/api/…", "body": {}, "expectStatus": 200 }] }`                           |
| `red-green`           | `{ "specs": ["apps/server/src/app/…/x.spec.ts"] }`, Vitest specs run by their Nx project                                                                    |
| `safety`              | `{ "invariant": "…", "provenBy": ["spec or bench run"] }`                                                                                                   |
| `scenario-comparison` | `{ "scenarios": ["cold-snap", "stale-co2"] }`, names of files in `tools/sandbox/scenarios`, played by `tools/showcase/scenarios.sh`                         |
| `event-timeline`      | `{}` for now, described in `proves` and `setup`                                                                                                             |
| `terminal`            | `{}`; `setup` names the command, run by `tools/showcase/terminal.sh <pr> <id> -- <command>`                                                                 |

Two conventions the format leaves to prose:

- **A `setup` starting with `Stub:`** is a state the fake driver cannot reach, such as a follower
  or a refusal. It is shot from the smoke test's stubbed API, and the plan lists the stub as a
  build obligation.
- **A path segment in braces**, such as `/api/nodes/{sim-pi}/configuration`, is a value the
  capture tool looks up: here, the id of the node `sim-pi`.

`capture: "now"` is for a before state that cannot be rebuilt from the merge-base later, such as
real hardware or production. The plan lists those under "Capture now", to be taken before any code
changes.

### Posting and reading a plan

```bash
node tools/showcase/plan-comment.mjs check <plan.json>          # refuses an invalid plan, warns about unknown pages, routes and scenarios
node tools/showcase/plan-comment.mjs render <plan.json>         # prints the comment
node tools/showcase/plan-comment.mjs post <issue> <plan.json>   # posts it, or updates the issue's plan comment
node tools/showcase/plan-comment.mjs read <issue>               # prints the issue's plan as JSON
```

- **Both halves of the comment are rendered from the JSON**, so they cannot disagree. Change the
  plan by changing the file and posting again, never by editing the comment.
- **The check refuses** an unknown kind, a missing field, an id that is not kebab-case or is
  repeated, a key the plan, its story, an evidence item, its `details` or a request does not take,
  a screenshot page written as a route pattern, such as `nodes/:slug`, since a page must be
  concrete to be shot, and a scenario comparison whose `scenarios` is not a list of names.
- **It warns** about a screenshot page with no route in `apps/web/src/app/app.routes.ts` or the
  report tabs in `apps/web/src/app/features/reports/report-tabs.ts`, and a request no
  `apps/server` controller handles, and a scenario with no file in `tools/sandbox/scenarios`. That
  is right only when the issue adds the page, route or scenario.
  Child routes of other features are not followed. A controller whose paths it cannot read, even
  through the string constants in its own folder, is named in a warning rather than skipped.
- **A tool reads the plan** by importing `fetchPlan` from `plan-comment.mjs`, or by finding the
  comment that starts with the marker in `gh api repos/{owner}/{repo}/issues/<n>/comments` and
  passing its body to `parsePlanComment` from `showcase-plan.mjs`.

## The evidence manifest

Each capture tool adds or replaces its own items in
`dist/showcase/<pr>/manifest.json`, matched by `id`, and keeps everyone else's:

```json
{
  "pullRequest": 265,
  "items": [
    {
      "id": "kebab-case-id",
      "kind": "api-examples",
      "commit": "abc1234",
      "capturedAt": "2026-12-02T06:00:00Z",
      "commentMarker": "<!-- showcase-api-examples -->",
      "files": { "data": "https://…/api.json" },
      "summary": "one line"
    }
  ]
}
```

`present` reads the plan and the manifest. An item is stale only when a commit since its capture
changed a file it shows, read from `git diff --name-only --no-renames <capture> <head>`. Every kind
counts `package-lock.json`, since a dependency bump changes what the app does. For screenshots, that
is anything under `apps/web/src`, `apps/web/public`, `apps/server/src` or `libs/`, the web app's
`project.json` and `proxy.conf.json`, the server's `webpack.config.js`, plus
`tools/pr-screenshots.sh`, its seeders and `tools/lib/`. For a walkthrough, it is the same app
sources, its own script, everything its script builds on under `apps/web-e2e/src/support/` and
`apps/web-e2e/src/stack/`, and what records it: `tools/showcase/walkthrough.sh`, its Playwright
config, the pacing, caption, cursor, timeline and encoding modules, `tools/e2e-stack.sh` and
`tools/lib/`. For API examples, it is `apps/server/src`, the server's `webpack.config.js`, `libs/`,
`tools/showcase/api-capture.sh` and the modules it runs, and `tools/lib/`. For a red-green proof, it
is the spec itself, anything else in its project, and `libs/`. For a terminal session, it is any file
in the checkout, since its command can run anything. Markdown files never count, and other
specs count only for the red-green proof that runs them. The rules are one table,
`EVIDENCE_DEPENDENCIES` in `storyboard.mjs`. A capture commit missing here is fetched from the PR;
one that cannot be found leaves its item stale, with that reason. Only a stale item is captured
again: `tools/showcase/present.sh stale <pr>` lists them, with why and the command for each, at any
point in review. The manifest lives only in the checkout that captured, so `present` elsewhere reads
the same items back from the PR's marked comments, and it always reads the screenshots from the
`<!-- pr-screenshots -->` comment, since `tools/pr-screenshots.sh` writes no manifest items. Media
goes to S3 through [../tools/lib/pull-request-media.sh](../tools/lib/pull-request-media.sh), like
the screenshots: see [Testing.md, Where PR media is stored](Testing.md#where-pr-media-is-stored).

## Capturing API examples and a red-green proof

Both tools run from the PR's pushed, clean head, like the screenshots, and read the plan of the
issue the PR body closes (`Closes #N`). `--plan <file>` reads a plan file instead. Each posts one
comment, updated on a rerun, uploads its JSON to the PR media bucket and records its items in
`dist/showcase/<pr>/manifest.json`. Sign in with `aws login` first.

```bash
tools/showcase/api-capture.sh <pr>                       # every api-examples item in the plan
tools/showcase/red-green.sh <pr>                         # every red-green item in the plan
tools/showcase/red-green.sh <pr> apps/server/src/app/rules/rules-config.spec.ts   # only these specs
```

To try either on the current checkout without posting or uploading anything, give a base with
`--local`. The base is the merge-base of `HEAD` and that ref, so a branch or a fix's parent both
work. The comment and the JSON go to `dist/showcase/local/`.

```bash
tools/showcase/api-capture.sh --local origin/main --plan dist/showcase/plans/<issue>.json
tools/showcase/red-green.sh --local 948a1fc^ apps/server/src/app/rules/rules-config.spec.ts
```

### API examples

- **Each side runs on a throwaway server** with the fake driver: the merge-base in a temporary
  worktree, then head. It uses ports 7050 (and keeps 4250 free for the web app it does not start)
  and the databases `tempestas_showcase_<pr>_before` and `_after`, so it never collides with
  `tools/e2e-stack.sh` or `tools/pr-screenshots.sh`. The stack is set up as for the screenshots:
  zones copied from the dev database, both simulated nodes admitted, a device on each relay pin.
- **A braced path segment is looked up** in the collection before it: `/api/nodes/{sim-pi}` lists
  `/api/nodes` and takes the id of the entity whose slug, name or id is `sim-pi`. When nothing
  matches, or that side has no such route, the text in the braces is used as it is.
- **A route the base lacks answers 404**, and that is the "before" of a new endpoint.
- **Each request records** the curl line (against the dev server on port 7000), the status, the
  `ApiErrorCode` from the body's `code`, and the response as pretty JSON. A status other than the
  plan's `expectStatus` is flagged in the comment and warned about, but does not stop the run.
- **Secrets are redacted** in paths, bodies and responses: any field whose name has a whole word
  from the secret columns the site snapshot refuses (see
  [Site Snapshots](Infrastructure/Site%20Snapshots.md#what-keeps-secrets-out)), such as `pinCode`
  or `MQTTPassword`, or an API key or authorization; any bearer token or JWT; and the password in a
  URL.
- **The comment**, marked `<!-- showcase-api-examples -->`, shows each request's status and code
  before and after, then the responses, folded when long. `api.json` holds everything in full.

### Red-green proof

- **Each spec, as it is at head, is copied into a worktree at the merge-base** and run there with
  its project's own Vitest config (the nearest `project.json`, then `vitest.config.*` or
  `vite.config.*`). Then it is run at head.
- **It must fail at the base**: a failing test, or a spec that does not load because what it tests
  does not exist yet. **It must pass at head.** A spec red only because it does not load is
  headed as such, so a reviewer checks the load error names what the PR adds.
- **A spec that passes at the base proves nothing**, and so does one Vitest never ran at the base,
  such as a spec outside its project's `include` there. One that fails at head is an error. In each
  case the tool prints the report, posts nothing and exits 3.
- **The comment**, marked `<!-- showcase-red-green -->`, shows each spec's result on both sides and
  the failing tests at the base with the first line of each failure.

## Comparing scenarios

A rule or control change is shown by what it does to the equipment: the same
[sandbox scenarios](../tools/sandbox/README.md#scenarios-failures-and-edges-checked-every-time)
played on the merge-base and on the branch. Like the tools above, it runs from the PR's pushed,
clean head, and reads the plan's `scenario-comparison` items, or the scenarios named after the PR.

```bash
tools/showcase/scenarios.sh <pr>                                  # every scenario-comparison item in the plan
tools/showcase/scenarios.sh <pr> cold-snap                        # only this scenario
tools/showcase/scenarios.sh --local origin/main broker-restart    # post and upload nothing
```

- **Each side is `tools/sandbox/scenario.sh` from its own checkout**: the merge-base in a temporary
  worktree, then head, as the virtual environments `scenarios-base` and `scenarios-head`, one
  scenario at a time. Each builds from its checkout's sample site, so a change to the site's rules
  shows too. Both play head's scenario file, so they are judged by the same expectations, and a
  scenario the PR adds is tried on the base as well: a base that cannot play it says so.
- **It is slow.** At 1x a scenario plays in real time, plus under a minute for `up.sh` on each
  side, so `broker-restart` takes about 13 minutes in all and the safety set about two and a
  quarter hours. Run it in the background. It needs what the sandbox needs, `mosquitto` and
  `mosquitto_sub` on the `PATH` among them.
- **It takes the `scenarios` stack lock** for the whole run, so two runs queue rather than compete
  for the sandbox's slots: see [Waiting for a stack](#waiting-for-a-stack). A queued run waits up
  to 4 hours, long enough for a safety set ahead of it, unless `SHOWCASE_LOCK_WAIT` says otherwise.
- **The comment**, marked `<!-- showcase-scenarios -->`, shows for each planned item and scenario
  pass or fail per expectation on each side, how long each side took with `up.sh`, the runtime of
  every wired relay with a role, and each zone's time in range and lowest temperature, with how far
  it came below or stayed above the band's floor. Time in range is read
  from `run.json`'s looks, each held until the next for at most a minute, against the band the
  Reports page reads from the zone's rules: above its highest heat on-setpoint, below its lowest
  cool one. Each side's `report.html` chart and `run.json` are linked, and `scenarios.json` holds
  it all.
- **The manifest gets one item per planned id**, with `files.data` the `scenarios.json` and
  `files["<scenario>-base-report"]`, `-base-run`, `-head-report` and `-head-run` each side's files.
  Its summary names how many expectations passed on each side and how long each took.
- **An expectation that fails at head is still posted**, since a reviewer must see it, and the tool
  exits 1. A scenario head could not play is not evidence: the report is printed, nothing is
  posted, and it exits 3. A merge-base that could not play is posted as such.

### The safety set

A change under `apps/server/src/app/rules` or the hardware seam, `apps/server/src/app/hardware`,
plans these scenarios in a `scenario-comparison` item, whatever else it picks, since each checks a
promise in [Safety.md](Safety.md) that such a change could break:

```json
{ "scenarios": ["stale-co2", "cold-snap", "node-stops-cleanly", "node-killed", "broker-restart", "spring-forward", "fall-back"] }
```

`burner-sticks-on` is left out while it fails on every checkout: nothing yet notices a burner that
keeps burning after the leader turned it off. Add it once that check exists.

## Recording a terminal session

Agent, install and command-line work is shown by what a command prints. One command records it,
from the PR's pushed, clean head, for one `terminal` item of the plan:

```bash
tools/showcase/terminal.sh <pr> <id> -- <command>...                    # posts it on the PR
tools/showcase/terminal.sh --plan <file> <pr> <id> -- <command>...      # for a PR that says "Part of #N"
tools/showcase/terminal.sh --local <id> -- <command>...                 # into dist/showcase/local/terminal/<id>/
```

- **script(1) from util-linux records it**, with its advanced timing log: every chunk of output
  with its time, in a pty sized 100 × 28 with `TERM=xterm-256color`. asciinema is GPL-3.0, and the
  project takes permissive dependencies only, so
  [`terminal-session.mjs`](../tools/showcase/terminal-session.mjs) turns script's logs into an
  asciicast v2 itself, `terminal.cast`, opening with the command at a `$` prompt. A pause longer
  than 2 s is cut to 2 s. The command runs in the checkout, with stdin closed, through `env`, so
  leading `NAME=value` words set variables as they would at a shell prompt.
- **It is drawn by our own renderer**: [`terminal-screen.mjs`](../tools/showcase/terminal-screen.mjs)
  plays the output into a screen that knows colours, carriage returns, erases, and cursor moves
  and saves. It also knows the alternate screen a menu draws on, and the scrolling region apt
  keeps its progress bar under.
  [`terminal-render.mjs`](../tools/showcase/terminal-render.mjs) draws a frame each time the screen
  changes in the Chrome the reel uses, then encodes the frames with the reel's frame size, rate and
  H.264 settings from `video-encoding.mjs`. The last screen is held for 3 s and kept as
  `terminal.png`. The GIF is made with `SHOWCASE_GIF_FILTER` from `tools/lib/ffmpeg.sh`, as the
  walkthroughs' are.
- **A credential never reaches the recording.** Any variable in the environment, or set as
  `NAME=value` on the command line, whose name has a word from the secret list the API examples
  redact, such as `SHOWCASE_DEMO_TOKEN` or `MQTT_PASSWORD`, has its value replaced with
  `[redacted]` wherever it is printed or typed, even split across two chunks or over several
  lines, as a key file is, and so does any
  bearer token or JWT and the password in a URL such as `mqtt://user:password@host`. The comment
  names each variable it masked, and says when it masked a token or a URL password. A credential
  under 4 characters is refused instead, since masking it would hide ordinary text.
- **Pass a credential through the environment or as `env NAME=value` before the command**, as in
  `env DEMO_TOKEN=made-up sh -c '... $DEMO_TOKEN ...'`, never typed inside a script. Only the
  `NAME=value` words before the command set variables, so one written inside an `sh -c` script
  could not be masked: a command that sets a credential-named variable there is refused.
- **A command that names a real host is refused**: elantris, patji, braize or taldain, in any case
  and inside an address. Record against the local stack or a virtual environment instead. A typed
  session on the dev box is the one exception, below.
- **It takes no stack lock**, since it starts nothing that holds a port: Chrome is driven over a
  pipe. A command that is itself a capture tool takes that tool's own lock.
- **The plan names the item.** It reads the plan of the issue the PR body closes, or `--plan`, and
  refuses an id that is not one of its `terminal` items. `--local` needs no plan.
- **A command that fails is still posted**, with its exit code, since a refusal can be the point;
  the tool warns.
- **The comment**, marked `<!-- showcase-terminal:<id> -->`, one per item and updated on a rerun,
  gives the plan's proof, the command, how long it ran and how it exited, what was masked, the GIF
  inline, the player, the mp4, the asciicast, `terminal.json` (the session with its whole
  transcript) and the transcript's end, folded.
- **The manifest gets one `terminal` item under the plan id**, with `command` and `files.data`,
  `cast`, `mp4`, `gif`, `poster` and `player`.

### A typed session

A command recorded on its own runs with stdin closed, so it cannot show someone typing, or
answering a prompt such as the install's "Start a new system / Join". A typed session can: a plain
step script that [`typed-session.mjs`](../tools/showcase/typed-session.mjs) plays into a pty of its
own, which `terminal.sh` records like any other command.

```text
# A comment is a line of its own. Without host, the session is a local bash.
host taldain
# Later waits give up after 120 s; 30 s until a timeout is set.
timeout 120
wait gunderwood@taldain
type sudo apt install ./tempestas.deb
wait Start a new system
# Keys: Enter, Tab, Space, Escape, Backspace, Up, Down, Left, Right, Ctrl-C, Ctrl-D.
key Down 2
key Enter
type-secret DEMO_ADMIN_PASSWORD
pause 1.5
type exit
```

```bash
tools/showcase/terminal.sh --local install -- node tools/showcase/typed-session.mjs install.steps
tools/showcase/terminal.sh <pr> <id> -- node tools/showcase/typed-session.mjs tools/showcase/typed-sessions/menu-answered.steps
```

- **`type` types at the walkthroughs' pace** from `pacing.mjs`, a key at a time with a little
  jitter, and pastes a line too long to type in under 2 s. Then it presses Enter.
- **`wait` looks only at what was printed after the last key**, colour codes ignored, so an earlier
  prompt never satisfies it. Over ssh the echo of what was typed can arrive after Enter, so wait
  for text the command itself does not contain. A wait that times out, or that the session ends before, stops the
  session with the text it waited for and the screen's last lines, instead of typing into the wrong
  prompt.
- **It runs on the dev box and nowhere else real.** `host` may name only a dev box, today taldain,
  and only under `--local`, which uploads and posts nothing. [`recording-rules.mjs`](../tools/showcase/recording-rules.mjs)
  holds the rule, and both `terminal.sh`'s check and the runner apply it; `terminal.sh` tells the
  runner where the recording goes through `SHOWCASE_TERMINAL_RECORDING`, so a session wrapped in
  another command is still held to it. A dev box opens only when that variable is `local`, so to
  rehearse a dev-box session outside `terminal.sh`, set `SHOWCASE_TERMINAL_RECORDING=local`. elantris, patji and braize are refused
  everywhere, and so is a session that types another real host's name. Without `host` it runs in a
  local bash, under any mode.
- **Typed text is masked like printed text.** `type-secret NAME` types the value of an environment
  variable whose name looks like a credential, so it is masked wherever it shows; a name that does
  not look like one, or is unset, is refused. A `type` line that sets a credential-named variable
  is refused, since its value would be recorded in clear.
- **End the script with `type exit`, or a `wait` for the last thing it prints.** Once the steps
  run out the session gets 5 s to finish and is then stopped, so a command still running, such as
  an install, would be cut off.
- **The recording opens on the session's own prompt**, not on the command that runs it.

## Waiting for a stack

Each throwaway stack takes one run at a time: the screenshots use 7020 and 4220, the walkthroughs,
the PR video and `tools/e2e-stack.sh` share the e2e stack's 7030 and 4230, and the API examples
use 7050. When several agents reach capture together, the tools queue for their stack instead of
refusing, so an agent runs each tool once and waits for it.

- **Each stack has a lock**, `$XDG_RUNTIME_DIR/tempestas/<stack>.lock` (or `/tmp/tempestas/`),
  held with `flock` for the whole run by [../tools/lib/stack-lock.sh](../tools/lib/stack-lock.sh).
  The screenshots and the API examples name theirs by server port, `screenshots-7020` and
  `api-examples-7050`, so a run moved to other ports with `PR_SCREENSHOTS_SERVER_PORT` or
  `SHOWCASE_SERVER_PORT` goes alongside instead of queueing. The e2e stack has one lock, `e2e`,
  whatever its ports, since its database name is fixed. The scenario comparison has one,
  `scenarios`, since each side's virtual environment takes the lowest free sandbox slot.
- **A run that has to wait says once who it waits for**:
  `waiting for the screenshots-7020 stack: PR #258 in 258-walkthrough-recorder`, the PR and the
  worktree, or the tool's name for a run with no PR.
- **A run that dies frees the stack, however it ends, even killed.** The lock is held by a small
  watcher, not by the servers the run starts. A run lists the servers and databases it starts in
  `<stack>.leftovers` beside the lock, and its tear-down empties the list. When the run's process
  is gone, the watcher stops each server's process group and drops each database still listed,
  then lets the lock go, so a run killed with `kill -9` leaves the next one a clear stack within
  a second or two. If the watcher dies with the run, as when a harness kills the run's whole
  process group, the next run to take the lock clears what is still listed before it starts. The
  watcher ignores SIGTERM and SIGHUP, so a run whose whole group is told to stop keeps the stack
  until its own tear-down has finished.
- **It gives up after 45 minutes**, 4 hours for the `scenarios` stack, or `SHOWCASE_LOCK_WAIT`
  seconds, and refuses with the holder named, so a hung run never blocks the rest forever.
- **The port check still follows the lock**, for anything outside the tools holding a port, such as
  a dev server or a stray process: the tool refuses and names the port, as before.
- **A tool started by another, such as `tools/e2e-stack.sh` under the recorders**, runs in its
  caller's turn instead of waiting for it.

## Recording what a PR does

Both recorders run on the e2e stack, on ports 7030 and 4230, so they take turns with each other and
with `tools/e2e-stack.sh`: see [Waiting for a stack](#waiting-for-a-stack).

### Paced walkthroughs

A PR video is the stack specs at test speed: no captions, no pause on the result, and a wait for a
node looks the same as a click. A walkthrough is a story for a person instead, with its own short
script and a recorder paced for reading:

```bash
tools/showcase/walkthrough.sh 270                      # every walkthrough, posted on PR #270
tools/showcase/walkthrough.sh 270 node-configuration   # only this one
npx nx record-walkthroughs web-e2e                     # record them locally, post nothing
WALKTHROUGH_TEMPO=present npx nx record-walkthroughs web-e2e   # slower, with larger captions
```

- **The scripts are `apps/web-e2e/src/walkthroughs/*.walk.ts`**: scenes of `caption`, `click`,
  `type`, `choose`, `waitFor` and `emphasis`. How to write one is in
  [../apps/web-e2e/src/walkthroughs/README.md](../apps/web-e2e/src/walkthroughs/README.md).
- **Every wait comes from [../tools/showcase/pacing.mjs](../tools/showcase/pacing.mjs)**, which
  has tests in the tools gate. The cursor glides 300–1000 ms by distance and rests 350 ms before
  the click; typing runs at about 14 characters a second, and anything longer than 1.8 s of typing
  is pasted; a caption is held `max(1.2 s, words × 280 ms + 800 ms)` after the page settles; an
  emphasis holds 2.5 s; scrolling takes 600 ms; each scene opens on a 2 s chapter card. A scene
  over 30 s or a walkthrough over 3 minutes is warned about. `present` slows all of it by 1.35×
  and enlarges the captions. Authors never write a wait.
- **The recording is a sharp 1920 × 1080 of the app's 1280-pixel layout.** The walkthrough config,
  [../apps/web-e2e/playwright.walkthrough.config.ts](../apps/web-e2e/playwright.walkthrough.config.ts),
  runs Chrome with `--force-device-scale-factor=1.5` as well as `deviceScaleFactor: 1.5` on a
  1280 × 720 viewport. Without the flag, Playwright's screencast comes out at 1280 × 720 whatever
  the scale factor; with it, the frames are rendered at 1.5×. The page is not zoomed, so menus,
  dialogs and click points line up as in the app.
- **Frames come from `page.screencast`**, as JPEGs, into `dist/showcase/walkthroughs/<name>/frames`.
  Each output frame at 30 fps shows the newest frame that had arrived by its wall-clock time, so a
  still page repeats its last frame. Frames of any other size, such as the first ones at the
  window's size, are dropped. They are encoded after the run, with libx264 at CRF 18, so a slow
  encoder never holds the screencast back.
- **The cursor, captions and spotlight are overlays** through `page.screencast.showOverlay`, and
  chapter cards are `showChapter`. Playwright's own `showActions` cursor is not used: it glides in
  at most 400 ms, too short for a long move.
- **A caption never covers what is being shown.** A caption describes the step after it, so that
  step's target is scrolled into view first. The caption is measured in the page and placed at the
  bottom, at the top, or beside an open dialog, whichever clears both that target and any dialog;
  [../tools/showcase/caption-placement.mjs](../tools/showcase/caption-placement.mjs) chooses, with
  tests, and the run warns about any caption that still lands on its subject. A click that moves
  to another page or opens or closes a dialog takes the caption away, since it described what was
  on screen before. The cursor moves off anything spotlighted.
- **A real wait is recorded in full, on screen, then squeezed.** `waitFor` first brings its
  target into view, and the wait is timed from there. A `waitFor` with `{ timelapse: true }` that
  took 3 s or more is sped up to 2 s with ffmpeg's `trim` and `setpts`, under a "⏩ 8 s later"
  badge giving the real seconds. A shorter wait plays at real speed, and with no time-lapse the
  real-time video is the final one, not encoded twice. A time-lapse is never unlabelled: latency
  is part of what the system does.
- **Each walkthrough writes a folder**: `<name>.mp4`, `chapters.json`, `captions.vtt`,
  `poster-<n>.png` (after each chapter card, and the end), `walkthrough.json`, and `timeline.json`,
  which has every step's measured and planned times, for checking the pacing.
- **`walkthrough.sh` posts them** the way `tools/pr-video.sh` posts videos: one player page from
  [../tools/pr-video/player.html](../tools/pr-video/player.html), with each chapter as a step, the
  mp4s, GIFs, captions, posters and `<name>.timeline.json` uploaded to the PR media bucket, and
  one comment marked `<!-- showcase-walkthrough -->`, updated on a rerun. It also adds or replaces
  a `walkthrough` item per walkthrough in `dist/showcase/<pr>/manifest.json`.
- **`record-walkthroughs` is not in the gate.** It runs every walkthrough on the e2e stack, so a
  walkthrough that no longer matches the app fails the next time anyone records it.

### A demo on the dev box

A walkthrough runs on the e2e stack's simulated nodes and puts them back. The install demo needs
the opposite: a real box set up the way its viewer will set up theirs, and left that way. A demo
does that, against the dev box's own web app:

```bash
tools/showcase/walkthrough.sh --local --box http://taldain:7000 admit-the-box
```

- **The scripts are `apps/web-e2e/src/demos/*.demo.ts`**, written with the same verbs and recorded
  by the same recorder, so the pacing, captions, cursor, chapter cards and encoding match the
  walkthroughs. A demo has no `prepare` or `cleanUp`: its steps are what the viewer is meant to do,
  and they stay done. The box's name comes from its address, so a script never spells one out.
- **Only a dev box, only under `--local`.** The box is given by name, today only taldain; elantris,
  patji and braize are refused as production boxes, and an address by number is refused since it
  could be any of them. Both `walkthrough.sh` and
  [../apps/web-e2e/playwright.demo.config.ts](../apps/web-e2e/playwright.demo.config.ts) check it,
  before a browser opens. A walkthrough written for the stack is refused against a box.
- **It starts no stack and takes no lock**, and uploads and posts nothing. The mp4 and GIF go to
  `dist/showcase/local/demos/<name>/`.
- **Most demos run once.** Admitting a node or claiming its pins cannot be undone from the app, so
  a demo that failed part-way is rerun on a box purged and reinstalled, as the install chapter does.
  Check each locator against the box's pages first, without clicking.

### Video of a PR

`tools/pr-video.sh` records the Playwright stack specs at test speed. A planned walkthrough is the
better evidence for something the user does; this video stays for a PR whose issue has no plan,
and for a reviewer to watch a stack spec the PR adds or changes:

```bash
tools/pr-video.sh 164                                             # every stack spec
tools/pr-video.sh 164 apps/web-e2e/src/stack/node-update.spec.ts  # only these
```

Like the [screenshots](Testing.md#screenshots-on-a-pr), it runs from the PR's pushed, clean
head, and checks for the PR media bucket before recording. It then:

- **needs ffmpeg**: `$FFMPEG` if set, otherwise `ffmpeg` on the `PATH`. It stops before recording
  if there is neither. Install it with `sudo apt install ffmpeg`.
- **records the specs** by running `tools/e2e-stack.sh` with `E2E_STACK_VIDEOS_FOLDER` set, which
  turns on Playwright's video of each test at 1280 × 860. A failing spec stops it, so only a
  passing run is posted. Playwright records with its own small LGPL ffmpeg build, which the script
  fetches into Playwright's cache with `npx playwright install ffmpeg` the first time.
- **joins each spec's tests into one mp4**. The reporter in
  [../apps/web-e2e/src/support/test-videos-reporter.ts](../apps/web-e2e/src/support/test-videos-reporter.ts)
  collects each test's webm in run order, and
  [../tools/pr-video/join-test-videos.mjs](../tools/pr-video/join-test-videos.mjs) encodes them
  with libx264, joins them, and writes `<spec>.test-starts.json`: where each test starts in the
  joined video. The player and the comment list these as steps.
- **converts each mp4 to a GIF** with the same ffmpeg. GitHub plays a GIF inline in a comment but
  not an mp4 posted through the API.
- **writes a player page to `dist/pr-video/<pr>/`**: `index.html` from
  [../tools/pr-video/player.html](../tools/pr-video/player.html), `videos.json`, and the mp4s. It
  plays each video with speed from 0.25× to 2×, frame stepping, and a jump to each test.
- **uploads the player, the mp4s and the GIFs** to the PR media bucket, into one folder for this
  run, and posts or updates one "Video" comment. For each spec, the comment gives its tests as
  steps, the GIF inline, a link to the player, and a link to download the mp4.

Anyone who can read the PR can open the player: it is served from the same folder as the videos.

## Presenting a PR

Once review has ended, the [`present`](../.claude/skills/present/SKILL.md) skill builds a deck and
publishes it as a web page in the PR's media folder, beside its evidence. It needs nothing but the
script, so a headless agent presents a PR the same way:

```bash
tools/showcase/present.sh <pr> [--fresh]          # checks, then writes the storyboard and the deck page; --fresh goes on either side of <pr>
tools/showcase/present.sh publish --local <pr>    # voices and renders the deck page again, after the narration is written; uploads nothing
tools/showcase/present.sh publish <pr>            # voices, renders, uploads to pr/<pr>/deck/ and posts the Presentation comment
```

- **It runs only once review has ended, with the gate green at head.** Review has ended when the
  latest `Review round N` has no findings, or has no blocking or important finding and a later
  `Nits addressed` or round answer follows it. For the overnight runs it has also ended when the
  latest round is round 3 or later, is answered, and marks every blocking and important finding in
  it fixed; the verified slide then says "Review stopped at the round-3 cap". A declined or
  unanswered blocking or important finding never ends review. A finding is a numbered item, a
  bullet, a `#### Blocking: …` heading or a table row, rated inline (`1. **blocking**: …`) or by
  the `### Blocking`, `### Important` or `### Nit` heading above it. An answer opens with
  `Round N addressed` or `Answering review round N`, with or without a heading. A round that rates
  something blocking or important (in bold, or by a heading) that `present` cannot read as a
  finding stops it with a message naming the round, rather than passing as clean.
  The `gate` check on GitHub must have passed at the PR's head; the deck's gate line comes from that
  check, never from the body. The head must be pushed, and its branch, if checked out here, free of
  uncommitted changes.
- **The presenter's words go in `dist/showcase/<pr>/narration.json`**, never in the storyboard. It
  holds only the scenes they change, keyed by scene id, with any of `narration`, `onScreen` and
  `content` (whose fields replace only those named). `render`, `publish`, the Presentation comment
  and the reel all apply it, so it survives `--fresh`. An edited headline over 12 words is refused,
  and an edit whose scene id is gone is printed as a warning and shown on no slide.
- **`--draft` builds it before review ends**, for the author to look at the deck while evidence is
  still being captured. It skips the review and gate checks, marks the storyboard `isDraft`, and
  `publish --draft <pr>` uploads its page, unvoiced, to `pr/<pr>/deck-draft/`, posting nothing.
  `publish` and the reel refuse a draft; a later gather replaces it without `--fresh`.
- **`--plan <file>` reads the plan from a file**, for gather and `stale`, as the capture tools do.
  A PR that is only part of its issue says `Part of #N`, which closes nothing, so its plan is not
  found otherwise.
- **The storyboard is a draft, rebuilt only with `--fresh`.** Without it, an existing storyboard
  stops `present`: `publish --local` renders the deck page from it, and `--fresh` rebuilds it from
  the evidence, keeping `narration.json`.
- **The storyboard**, `dist/showcase/<pr>/storyboard.json`, follows one arc: Problem (the plan's
  "before"), Change, See it (screenshots before and after, each page under the plan item with the
  capture's id when that item lists the page, or else the first one listing it; the walkthrough and
  then each chapter by its still from the chapter's end, once its step is done; each terminal
  session, its video beside the command and how it exited, or with no video its still beside the
  end of its transcript), Under the hood (the
  API examples), Proof (red-green, the safety invariant, the gate and the other checks under
  "Verified locally", bench runs marked), Hardened in review (each blocking and important finding,
  paired by number with its answer in `Round N addressed`, or by its place among its rating when the
  answer's bold lead names one), and What's next ("After merge"). Each scene has its words on screen
  (12 at most), its narration for the speaker notes, its evidence and its length in seconds.
- **A scene with no evidence is left out, never faked.** Planned items nothing captured are listed
  as left out, and so are kinds with no capture tool yet: event timelines and scenario comparisons.
  With no manifest in the checkout, the screenshots, walkthrough, API examples, red-green proof,
  scenario comparisons and terminal sessions are read from their marked PR comments; a walkthrough
  read that way has no chapter stills. With both, items are matched by id. A copy captured at head
  wins; between two stale copies the later capture wins, and the comment's copy wins a tie. A safety
  proof the plan names is shown as **planned** until the PR shows it ran: the red-green spec at
  exactly the path the proof names, green at head; for a proof that names
  `tools/sandbox/scenario.sh <name>`, that scenario passing at head in a scenario comparison,
  read from the manifest or the Scenarios comment's `scenarios.json`; or a "Verified locally" bullet that opens `Bench run on <host>:` for a proof
  that names that host, or `Scenario run: <name>` for a proof that names that scenario (either lead
  may be bold). A proof that names several scenarios, each with its own command, is shown only
  once every one has. A comparison is stale once the server, `apps/sim`, either agent,
  `apps/broker`, `libs`, `tools/sandbox`, the scenarios tool or `package-lock.json` changes after
  it, and `present.sh stale` prints `tools/showcase/scenarios.sh <pr>` to play it again. A
  scenario that fails or did not play at head marks its proof **failed**, never planned or proven:
  the slide heads it "Proof failed", sets it apart and the narration says so. A proof is never
  read from other prose.
- **Stale evidence is listed with why and the command that captures it again.** `present` does
  not recapture itself, since capture is slow and uses the shared stacks. A slide's footer says
  which commit its evidence was captured at, and either "nothing it shows has changed since" or,
  when stale, that it is older than head.
- **The deck page** is `dist/showcase/<pr>/deck/index.html` with `deck.css`: one `<section>` per
  slide, 1920 × 1080, its speaker notes in an `<aside>`. Slides link each screenshot, still and
  walkthrough video by its media bucket URL, so nothing is uploaded with the deck but the page and
  any crop the narration step saved in `deck/crops/`, and a walkthrough of any size plays on its
  poster. A picture the evidence lacks is left off its slide, never drawn as an empty frame.
- **The page shows one slide at a time**, scaled to the window. The arrow keys, Page Up and Down,
  Home and End, the buttons or a swipe move between slides; N or the Notes button shows the speaker
  notes. Its address follows the slide, as `#<scene id>`, so a link can open one. Printing it saves
  a PDF of one slide a page. It loads the reel player's Inter and JetBrains Mono, with Space
  Grotesk for headlines.
- **The deck lives at `pr/<pr>/deck/index.html`** in the PR media bucket, uploaded through
  `tools/lib/pull-request-media.sh` with `no-cache`, so a rerun replaces it under the same URL. The
  publisher may only put files, so a crop dropped since the last run stays until the bucket expires
  it.
- **`publish` refuses a storyboard built before the PR's head**, as the reel does. `--local` renders
  whatever storyboard there is.
- **Each slide's narration is spoken**, by Amazon Polly. `publish` voices every scene that has
  narration before it renders; see [Spoken narration](#spoken-narration).
- **The Presentation comment**, marked `<!-- showcase-presentation -->`, links the deck, says how
  to move through it and how to hear a voiced deck, and names stale and left-out evidence. A rerun updates the same comment.
  Anyone who can read the PR can open the deck.

### Spoken narration

`publish` and `publish --local` run
[`narration-audio.mjs`](../tools/showcase/narration-audio.mjs) before rendering, so the deck and the
reel can be listened to as well as read.

- **Polly voices each scene's narration** as an mp3, through the AWS CLI's
  `polly synthesize-speech` with the same `AWS_PROFILE=wayfinder` sign-in the media bucket uses, in
  `ca-central-1`. The words are the scene's `narration` with `narration.json` applied, as plain
  text. The cover has no narration, so it has no clip.
- **The voice is Ruth, a neural en-US voice**, chosen for sounding like a person giving a
  briefing rather than reading. It is `POLLY_VOICE` in `narration-audio.mjs`. To change it, set
  `voiceId` to another neural voice (`aws polly describe-voices --engine neural --region
ca-central-1` lists them) and publish again: the voice is part of each clip's name, so every
  slide is voiced again in the new voice.
- **A clip is named by a hash of its words, voice and engine**, as
  `deck/narration/<hash>.mp3`. Before calling Polly, `publish` reuses a clip already in
  `dist/showcase/<pr>/deck/narration/`, then one already published under `pr/<pr>/deck/narration/`,
  so publishing again, even from a fresh checkout, voices only slides whose words changed. Clips no
  slide uses any more are deleted locally.
- **Each run prints the voice, the clips voiced and reused, the characters sent to Polly and what
  they cost.** Neural voices cost $16 a million characters, so a deck of ten slides of about 400
  characters each costs about six cents to voice the first time, and nothing to republish
  unchanged.
- **The clips upload beside the deck**, under `pr/<pr>/deck/narration/`, through
  `tools/lib/pull-request-media.sh`. `publish --local` links the local files and uploads nothing.
  If Polly cannot be reached there, it warns and renders the deck muted; `publish` stops instead.
- **The page gets Listen and Play all.** Listen, shown on a voiced slide, plays its clip. Play all
  reads the deck from the current slide and turns each slide when its clip ends, or when its
  walkthrough video ends if that is later; a slide with no clip is held for 4 s. It stops on the
  last slide, or when pressed again. On a phone the bar wraps, with Listen and Play all on a line
  of their own.
- **Muted, it is the same deck.** The words stay on each slide and in the notes. If the browser
  blocks sound, Play all stops and says the words are in the notes; a clip that fails to load is
  skipped. Keys, swipe, notes and print work as before.

## A reel that plays by itself

A deck needs a presenter. The reel tells the same story with nobody there: a 1920 × 1080, 30 fps
mp4 of about one to two minutes, made from the storyboard `present` wrote with `narration.json`
applied, so its cards carry the same words as the deck.

```bash
tools/showcase/present.sh <pr>                     # first: writes dist/showcase/<pr>/storyboard.json
tools/showcase/reel.sh --local <pr>                # previews it only, into dist/showcase/<pr>/reel/player/
tools/showcase/reel.sh <pr>                        # renders, uploads, and posts the Reel comment
tools/showcase/reel.sh --comment-on <other> <pr>   # posts it on another PR, such as a merged PR's follow-up
```

- **It is narrated by the deck's clips.** `reel.sh` voices the narration first, as `publish`
  does, reusing the deck's clips. Each part with a clip has it laid under the part, starting once
  the part's 0.4 s fade-in ends, and the part is held until the clip ends plus a 1 s pause: a card
  is held longer, a screenshot pair holds its after shot, and a walkthrough holds its last frame.
  Those longer parts count against the two-minute budget. The clips are mixed into one AAC track
  with ffmpeg once the parts are joined. A reel with no clips stays silent.
- **It opens on a title card**, then the story cards (the problem, then the change and why), the
  desktop screenshots, the walkthrough, each terminal session, the API and red-green cards, the safety invariant, the
  checks, the review findings and the steps after merge, in the storyboard's order, and ends on a
  card linking the PR. Chapter scenes are left out, since the walkthrough clip shows them.
- **Every card is held long enough to read**, or to hear, whichever is longer: 1.5 s to find the words, then a second for every
  three and a half, and never under 4.5 s, all of it fully on screen. The 0.4 s fades in and out
  come on top.
- **A card stops above its footer.** Each step after merge shows its first sentence. When the
  checks, findings or steps would run into the footer, the card shows as many as fit and ends on
  "And N more on the PR."
- **The story is told first.** A story card shows its whole first sentence, and the sentences after
  it as long as the required parts leave room, before any optional scene is considered.
- **A screenshot pair pans and wipes.** The before shot pans slowly down the page for 4 s, a 1.5 s
  wipe brings in the after shot at the same place, and it pans back up for 4 s. A shot with no
  before only pans. Phone shots stay in the deck.
- **A failed download stops a posted reel.** Each file is tried three times, waiting longer each
  time. If one still fails, `reel.sh <pr>` stops rather than post a reel with a part missing.
  `--local` renders a preview anyway: a screenshot whose before shot failed only pans, one whose
  after shot failed is left out, and so is a walkthrough whose video failed.
- **The walkthrough plays as recorded**, with its captions, chapter cards and time-lapse badges.
  The reel only fades it in and out. **A terminal session plays the same way**, as its mp4, and
  one whose video failed is left out.
- **It stays under two minutes** (118 s). Required are the title, the story, the first walkthrough
  and the end card. The rest goes in by priority, in the room the story leaves: screenshots, terminal
  sessions and other walkthroughs, then the API, red-green and safety cards, then the checks, the findings, and
  the steps after merge. Once one is dropped, nothing of a lower priority goes in. A walkthrough
  longer than the budget is still played whole, and the tool warns. What is left out is printed and
  listed in the comment.
- **Stale evidence says so**, as "Captured at `<commit>`, not at head `<head>`", on its card or in
  the corner of its picture, and the comment lists it. Evidence captured before head that nothing
  since has changed carries no note. The other commit may be older than head or a later build, such
  as a walkthrough recorded on another branch.
- **Cards are HTML** shot by the same Chrome the walkthroughs record with, so the fonts match. The
  reel encodes every part itself, walkthrough included, with the H.264 settings in
  `video-encoding.mjs`, so the parts join without encoding again. It needs the system ffmpeg and
  ffprobe: `$FFMPEG` and `$FFPROBE`, or the ffprobe beside that ffmpeg, or both on the `PATH`.
  `reel.sh` checks for both before it renders.
- **It refuses a stale storyboard**: the storyboard's head must be the PR's head. Run `present.sh`
  again first.
- **The Reel comment**, marked `<!-- showcase-reel:<pr> -->` with the number of the PR shown, so two
  reels posted on one PR never overwrite each other, shows the parts with their start times, the
  GIF, and links to the player (a jump to each part) and the mp4. The reel is recorded in the
  manifest as kind `reel`, id `reel`, with `files` `{ mp4, gif, player, poster }`.

## When to update this file

- An evidence kind is added, or its `details` change
- The plan or manifest format changes
- A capture tool is added, or what one records or posts changes
- The reel's timing, order or parts change
- The narration's voice, price or reuse changes
