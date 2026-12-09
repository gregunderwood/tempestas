---
name: open-pr
description: Open a pull request for tempestas the way this repo expects. Covers the gate, the PR body, capturing the evidence the issue's showcase plan lists, and naming what was not captured. Use when a branch's work is done and is ready for a PR, or when a PR's evidence needs capturing or refreshing.
---

# Open a PR

The work is on its own branch, `<issue#>-<short-slug>` off `main`, for one issue. Follow these steps in order.

## 1. Run the gate

Run it before opening the PR, not after.

```bash
npx nx run-many -t lint,typecheck,test,build,migration-round-trip
npx nx test server --coverage
npx nx test hub --coverage
```

- `migration-round-trip` needs Docker running.
- Coverage thresholds are checked only by the `--coverage` run.
- In a worktree, check `NX_WORKSPACE_ROOT_PATH` first. If it points at the main checkout, Nx
  checks the main checkout and still reports success. Prefix every call with
  `NX_WORKSPACE_ROOT_PATH=$PWD NX_DAEMON=false`, and give the worktree its own `node_modules`
  (`cp -al` from the main checkout, never a symlink).

If anything fails, fix it before going on.

## 2. Commit and push

- Use a conventional-commit subject (`feat(web):`, `fix(server):`, `docs:`) with a body that says why.
- Add `Signed-off-by` (`git commit -s`).
- **Never add a `Co-Authored-By` trailer or any other AI attribution.**

## 3. Open the PR

Write the body in this shape:

```markdown
Closes #N.

<One paragraph on why the change was needed.>

## What changed

- **A bold sentence for each change.** Then any detail.

## Verified locally

<The gate, plus anything run on real hardware or a real stack.>

## Not captured

<Only when a planned item was not captured: one bullet per item, `**<id>**: <the reason>.`>

## After merge

<Deploys and hardware steps still to do. Say what is deliberately left out and which issue tracks it.>
```

If the branch has been deployed to elantris for a bench test, say so under Verified locally,
because the box is then running code `main` does not have. Write a bench run as a bullet that
opens `**Bench run on <host>:**`. That lead is the only way `present` counts a bench run as the
proof of a planned safety item. A sandbox scenario played by hand is written the same way, as a
bullet that opens `**Scenario run: <name>.**`, and counts for a safety proof naming
`tools/sandbox/scenario.sh <name>`.

## 4. Capture what the showcase plan lists

Read the plan on the issue the PR closes:

```bash
node tools/showcase/plan-comment.mjs read <issue>
```

Run each item's tool from the PR's pushed, clean head. Each posts one comment on the PR and updates
it on a rerun, so rerun it after pushing commits that change what it shows. The tools that read
the plan find it through the PR body's `Closes #N`; for a PR that is only `Part of #N`, save the
plan with `node tools/showcase/plan-comment.mjs read <issue> > dist/showcase/plans/<issue>.json`
and pass `--plan` to the tool.

| `kind`                | Command                                                                                                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `screenshots`         | `tools/pr-screenshots.sh <pr> <page>...`, the `pages` from `details`. Add `--after-only` for `"mode": "after-only"` and `--history` for `"history": true`.                                                                                       |
| `walkthrough`         | `tools/showcase/walkthrough.sh <pr> <name>...`, each name the `script` file's name without `.walk.ts`.                                                                                                                                           |
| `api-examples`        | `tools/showcase/api-capture.sh <pr>`, for every `api-examples` item.                                                                                                                                                                             |
| `red-green`           | `tools/showcase/red-green.sh <pr>`, for every `red-green` item.                                                                                                                                                                                  |
| `scenario-comparison` | `tools/showcase/scenarios.sh <pr>`, for every `scenario-comparison` item. Slow: run it in the background, and keep the time each side took in the PR body.                                                                                       |
| `safety`              | No tool. Its proof is the red-green spec it names, the scenario it names passing at head in the Scenarios comment, or a `**Bench run on <host>:**` or `**Scenario run: <name>.**` bullet. A scenario failing at head shows as failed.            |
| `terminal`            | `tools/showcase/terminal.sh <pr> <id> -- <command>`, once per item, with the command its `setup` names. Add `--plan <file>` when the body says `Part of #N`. A credential goes in as `env NAME=value` before the command, never inside a script. |
| `event-timeline`      | No tool yet. Name the item under Not captured, and put anything checked by hand under Verified locally.                                                                                                                                          |

- **A screenshot `setup` that starts with `Stub:`** is a state the fake driver cannot reach. Shoot
  it from the e2e smoke test's stubbed API and fake socket: [docs/Testing.md, Screenshots on a
  PR](../../../docs/Testing.md#screenshots-on-a-pr).
- **Each stack takes one run at a time, and the tools queue for it.** The walkthroughs and the
  video use the e2e stack's 7030 and 4230, like `tools/e2e-stack.sh`; the screenshots use 7020 and
  4220, and the API examples 7050. A tool whose stack is busy prints once which PR and worktree
  hold it and waits its turn, so run it in the background and wait for it to finish rather than
  retrying by hand: a foreground call times out long before the wait can end. It refuses
  only after 45 minutes (`SHOWCASE_LOCK_WAIT`, in seconds), naming the holder, or when something
  outside the tools holds a port, naming the port: put either reason under Not captured. See
  [docs/Showcase.md, Waiting for a stack](../../../docs/Showcase.md#waiting-for-a-stack).
- **The uploads need AWS credentials.** Sign in first with `aws login`, and set `AWS_PROFILE` if
  the profile is not the default. See [docs/Testing.md, Where PR media is
  stored](../../../docs/Testing.md#where-pr-media-is-stored).
- **A terminal session never records a credential or a real host.** `terminal.sh` masks the value
  of any variable whose name looks like a credential, any bearer token or JWT and any password in a
  URL, and refuses a command naming elantris, patji, braize or taldain. Give a planned demo
  credential a made-up value, never a real one, and pass it through the environment or as
  `env NAME=value sh -c '... $NAME ...'`, never typed inside a script, which is refused.
- **A `"capture": "now"` item** was taken before any code changed, so no tool posts it on the PR.
  Put what it showed under Verified locally, as a `**Bench run on <host>:**` bullet for hardware,
  or name it under Not captured.
- **What each tool does** is in [docs/Showcase.md](../../../docs/Showcase.md).

**If the issue has no plan**, as for one started before plans, post screenshots before and after
for a page the PR changes, as above, and a video if the PR is about interaction or adds or changes
a stack spec:

```bash
tools/pr-video.sh <pr> [spec...]   # e.g. apps/web-e2e/src/stack/node-update.spec.ts
```

It records the Playwright stack specs and needs ffmpeg: `$FFMPEG`, or `ffmpeg` on the `PATH`. See
[docs/Showcase.md, Video of a PR](../../../docs/Showcase.md#video-of-a-pr).

## 5. Name what was not captured

Every planned item not shown on the PR, by its comment or a Verified locally bullet, goes under
`## Not captured` in the PR body, with the reason: no tool for its kind yet, an AWS sign-in that has expired, a state that could not be
reached. Update the body with `gh api -X PATCH repos/{owner}/{repo}/pulls/<pr> -F body=@<file>`,
since `gh pr edit` fails here. The reviewer rates missing evidence with no reason as important.

## 6. Hand over to review

Review then follows [review-round](../review-round/SKILL.md). Merging is the user's call: never
merge your own PR, and never push to `main`.
