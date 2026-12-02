# Showcase

## What it is

A PR's showcase is the evidence that tells its story to developers and product owners: what hurt
before, what changes, and why it can be trusted. It is decided when the issue starts, not when the
PR opens, so the implementation can build what the evidence needs, such as a stubbed follower
state the fake driver cannot reach. On #252 nothing had planned for the confirmation and follower
states, and they had to be shot from stubs made by hand at the end.

Four pieces make a showcase:

1. **Plan**, when the issue starts: the [`plan-showcase`](../.claude/skills/plan-showcase/SKILL.md)
   skill posts one plan comment on the issue.
2. **Capture**, before review: each tool captures the plan's items of its kind and records them in
   the PR's manifest. Screenshots and the stack-spec video work today, through
   [`open-pr`](../.claude/skills/open-pr/SKILL.md). The walkthrough recorder is coming in #258,
   API examples and the red-green proof in #260.
3. **Review**: the reviewer checks the evidence against the plan. Wiring this into
   [`review-round`](../.claude/skills/review-round/SKILL.md) is coming in #262.
4. **Present**, after review: a deck built from the plan and the manifest is coming in #261, and a
   self-playing reel in #263.

## Key files

- [../.claude/skills/plan-showcase/SKILL.md](../.claude/skills/plan-showcase/SKILL.md) — how to decide an issue's evidence and post the plan
- [../tools/showcase/plan-comment.mjs](../tools/showcase/plan-comment.mjs) — checks, renders, posts and reads a plan
- [../tools/showcase/showcase-plan.mjs](../tools/showcase/showcase-plan.mjs) — parses, validates and renders a plan; import it rather than parsing the comment again
- [../tools/showcase/known-routes.mjs](../tools/showcase/known-routes.mjs) — the web pages and API routes this checkout has, for the plan's check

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

| `kind`                                              | `details`                                                                                                                                                   |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `screenshots`                                       | `{ "pages": ["nodes/sim-pi", "reports=reports/runtime"], "mode": "before-after \| after-only", "history": false }`, the `tools/pr-screenshots.sh` arguments |
| `walkthrough`                                       | `{ "script": "apps/web-e2e/src/walkthroughs/<name>.walk.ts" }`                                                                                              |
| `api-examples`                                      | `{ "requests": [{ "name": "…", "method": "GET\|POST\|PUT\|PATCH\|DELETE", "path": "/api/…", "body": {}, "expectStatus": 200 }] }`                           |
| `red-green`                                         | `{ "specs": ["apps/server/src/app/…/x.spec.ts"] }`, Vitest specs run by their Nx project                                                                    |
| `safety`                                            | `{ "invariant": "…", "provenBy": ["spec or bench run"] }`                                                                                                   |
| `event-timeline`, `scenario-comparison`, `terminal` | `{}` for now, described in `proves` and `setup`                                                                                                             |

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
node tools/showcase/plan-comment.mjs check <plan.json>          # refuses an invalid plan, warns about unknown pages and routes
node tools/showcase/plan-comment.mjs render <plan.json>         # prints the comment
node tools/showcase/plan-comment.mjs post <issue> <plan.json>   # posts it, or updates the issue's plan comment
node tools/showcase/plan-comment.mjs read <issue>               # prints the issue's plan as JSON
```

- **Both halves of the comment are rendered from the JSON**, so they cannot disagree. Change the
  plan by changing the file and posting again, never by editing the comment.
- **The check refuses** an unknown kind, a missing field, an id that is not kebab-case or is
  repeated, a key the plan, its story, an evidence item, its `details` or a request does not take,
  and a screenshot page written as a route pattern, such as `nodes/:slug`, since a page must be
  concrete to be shot.
- **It warns** about a screenshot page with no route in `apps/web/src/app/app.routes.ts` or the
  report tabs in `apps/web/src/app/features/reports/report-tabs.ts`, and a request no
  `apps/server` controller handles. That is right only when the issue adds the page or route.
  Child routes of other features are not followed. A controller whose paths it cannot read, even
  through the string constants in its own folder, is named in a warning rather than skipped.
- **A tool reads the plan** by importing `fetchPlan` from `plan-comment.mjs`, or by finding the
  comment that starts with the marker in `gh api repos/{owner}/{repo}/issues/<n>/comments` and
  passing its body to `parsePlanComment` from `showcase-plan.mjs`.

## The evidence manifest

Coming with the capture tools in #258 and #260. Each capture tool adds or replaces its own items in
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

`present` reads the plan and the manifest. Any item whose `commit` is not the PR head is stale and
is captured again first. Media goes to S3 through
[../tools/lib/pull-request-media.sh](../tools/lib/pull-request-media.sh), like the screenshots: see
[Testing.md, Where PR media is stored](Testing.md#where-pr-media-is-stored).

## When to update this file

- An evidence kind is added, or its `details` change
- The plan or manifest format changes
- A capture tool, `present` or the reel is built, so its "coming in" note goes
