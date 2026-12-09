---
name: plan-showcase
description: Decide what evidence a tempestas issue's PR will show, before it is built, and post it on the issue as one showcase plan comment. Covers the story, the evidence list by kind, the build obligations, and what to capture now. Use when an issue starts, when its scope changes, or when asked what an issue's PR should show.
---

# Plan an issue's showcase

The plan decides what the PR will show while there is still time to build for it: a stubbed state,
a seed, a walkthrough script. It is written for **developers and product owners**, so say what a
person sees or can do, not how the code does it. The evidence kinds, the plan format and how the
plan is used later are in [docs/Showcase.md](../../../docs/Showcase.md). Follow these steps in order.

## 1. Read the issue

```bash
gh issue view <n> --json title,body,comments --jq '.title, .body, (.comments[] | "--- \(.author.login):\n\(.body)")'
```

`gh issue view --comments` fails in this repo because of classic Projects. Read the "Done when"
closely: each item in it should be proved by something in the plan. Read the issues it builds on
too, and any earlier plan:

```bash
node tools/showcase/plan-comment.mjs read <n>
```

## 2. Look at the code the issue will touch

Find the pages, controllers, rules and agent code the change will reach, and classify it with the
signals table in [docs/Showcase.md](../../../docs/Showcase.md#evidence-kinds). Start from:

- `apps/web/src/app/app.routes.ts` and `apps/web/src/app/features/` for pages;
- `apps/server/src/app/*/*.controller.ts` for endpoints, and `libs/domain` for `ApiErrorCode`;
- `apps/server/src/app/rules/` and `apps/sim/` for rules and control;
- `apps/server/src/app/hardware/`, `apps/server/src/app/devices/`, `apps/agent-linux/` and
  `apps/agent-micropython/` for relays, GPIO, MQTT and failsafes.

If anything touched can energise a relay, read [docs/Safety.md](../../../docs/Safety.md) first.

## 3. Decide whether there is a showcase

Docs-only and refactor-only work has **no showcase**: there is nothing to see beyond the diff and
the gate. Write the story, set `"noShowcase": true` with an empty `evidence` list, and go to
step 7. A refactor that changes what a page shows or what an endpoint answers is not refactor-only.

## 4. Write the story

Three sentences in `story`, in plain words a product owner follows:

- `before`: the pain today, as someone feels it.
- `change`: what changes for them.
- `why`: why it matters.

## 5. List the evidence

One item per thing to prove, each with:

- `id`: kebab-case and unique in the plan, such as `send-walkthrough`. The capture tools match
  items by it.
- `kind`: one from the table in [docs/Showcase.md](../../../docs/Showcase.md#evidence-kinds).
- `proves`: one sentence a product owner can check against what they see.
- `setup`: the state it needs, or empty. A state the fake driver cannot reach, such as a follower,
  a refusal or a failing node, starts with `Stub:`. It is shot from the smoke test's stubbed API.
- `capture`: `now` for a before state that cannot be rebuilt from the merge-base later, such as
  real hardware or production; otherwise `pre-review`.
- `details`: what that kind needs, as [docs/Showcase.md](../../../docs/Showcase.md#the-plan) lists.

These rules are not optional:

- **A safety item is mandatory** when the change touches a relay, a failsafe level, GPIO, the
  dead-man, a retained or command topic, or the hardware seam. State the invariant and name the
  specs, scenarios or bench run that prove it, each scenario as its own
  `tools/sandbox/scenario.sh <name>`.
- **A rule or control change gets a scenario comparison**: the same scenarios run on the base and
  the branch, named in `details.scenarios` from `tools/sandbox/scenarios`.
- **A change under `apps/server/src/app/rules` or the hardware seam, `apps/server/src/app/hardware`,
  plays the safety set** listed in [docs/Showcase.md](../../../docs/Showcase.md#the-safety-set),
  whatever else it picks.
- **A walkthrough for anything the user does**, with its script under
  `apps/web-e2e/src/walkthroughs/<name>.walk.ts`.
- **API examples cover the happy path and each `ApiErrorCode`** the endpoint can answer. Write a
  value the capture tool looks up in braces, such as `/api/nodes/{sim-pi}/configuration` for that
  node's id.
- **Use only page paths, API routes and scenarios that exist**, or that the issue adds. Step 7's check
  warns about any it cannot find on this checkout. A screenshot page is a concrete path, such as
  `nodes/sim-pi`, never a pattern like `nodes/:slug`.
- **On a rerun, keep the id of every item that still exists**, and only add or remove ids. The
  manifest matches captures to items by id, so a renamed item loses its capture.

## 6. List the build obligations

One sentence for each thing the implementation must add so the evidence can be captured: a stub
the smoke test needs, a seed, a refusal on the virtual node, a walkthrough script.

## 7. Check, read, and post

Write the plan as JSON to `dist/showcase/plans/<n>.json`, in the format in
[docs/Showcase.md](../../../docs/Showcase.md#the-plan). Then:

```bash
node tools/showcase/plan-comment.mjs check dist/showcase/plans/<n>.json    # refuses an invalid plan, warns about unknown routes and scenarios
node tools/showcase/plan-comment.mjs render dist/showcase/plans/<n>.json   # the comment, to read before posting
node tools/showcase/plan-comment.mjs post <n> dist/showcase/plans/<n>.json
```

Fix every problem `check` names. For each warning, confirm the issue adds that page, route or
scenario, or correct the name. `post` puts **one** comment on the issue, marked `<!-- showcase-plan -->`, with
the readable sections first and the JSON last. Both halves are rendered from the same JSON, so
never edit the comment by hand: change the file and post again, and the same comment is updated.

## 8. Hand over

- Capture every `now` item straight away, before any code changes.
- The implementation builds the obligations along with the change.
- When the PR opens, [open-pr](../open-pr/SKILL.md) captures the rest.
