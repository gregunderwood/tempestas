---
name: review-round
description: Review a tempestas pull request in rated rounds, or answer one as its author. Covers how to rate findings as blocking, important or nit, checking the evidence against the issue's showcase plan, the Review round N comment and its answers, fixing between rounds, the Nits addressed clean-up that ends the loop, and presenting the PR after it. Use when asked to review a PR, or to address review findings on one.
---

# Review a PR in rounds

The review loop runs for at most three rounds. It ends when a round finds nothing or only nits,
or when round 3's blocking and important findings are all answered fixed. There is never a
round 4.

## As the reviewer

The reviewer must not be the author of the change. Review against the PR's issue and
[AGENTS.md](../../../AGENTS.md). Read [docs/Safety.md](../../../docs/Safety.md) first if anything in
the change can energise a relay.

- **Round 1 reviews the whole PR**, its evidence included.
- **Rounds 2 and 3 review only what changed since the previous round.** Review the commits
  pushed after the previous `Review round` comment, with any evidence captured again, and rule on
  each blocking and important finding's answer:
  - **`**Fixed.**`**: check that it is fixed. If it is not, raise it again at its rating.
  - **`**Partly fixed.**`, `**Declined.**` or `**Left.**`**: accept the reason and drop the
    finding, or raise it again at its rating, saying why the reason does not hold.
- Rate new findings in rounds 2 and 3 as usual. Do not go looking through the rest of the PR
  again, but report anything blocking or important you happen to see outside those commits.

### Check the evidence against the plan

Read the showcase plan on the issue the PR closes:

```bash
node tools/showcase/plan-comment.mjs read <issue>
```

Every planned item should have its comment on the PR, captured as [open-pr](../open-pr/SKILL.md)
step 4 says, or be named under the PR body's `## Not captured` with a reason. Look at each piece:
compare screenshots before with after, watch each walkthrough, read the API examples and the
red-green proof. A safety item is proven by the red-green spec it names or by a Verified locally
bullet that opens `**Bench run on <host>:**`.

- **Planned evidence that is missing**, with no sound reason under Not captured, is **important**.
- **Evidence that shows wrong behaviour** is **blocking**, as the behaviour itself would be.

If the change needs evidence the plan lacks, add it to the plan, then rate its absence important.
Change the plan through its file, never by editing the comment, since both halves of the comment
are rendered from the JSON:

```bash
mkdir -p dist/showcase/plans
node tools/showcase/plan-comment.mjs read <issue> > dist/showcase/plans/<issue>.json
# add the item, keeping every existing id
node tools/showcase/plan-comment.mjs check dist/showcase/plans/<issue>.json
node tools/showcase/plan-comment.mjs post <issue> dist/showcase/plans/<issue>.json
```

`post` updates the issue's plan comment in place.

If the issue has no plan, check instead for screenshots if the PR changes what a page shows, and a
video if it is about interaction or adds or changes a stack spec.

If the PR adds or changes an e2e spec, run it, since the gate only lints and typechecks them:
`npx nx e2e web-e2e` for the smoke spec, `tools/e2e-stack.sh <spec path>` for a Playwright stack spec.

### Rate each finding

| Rating        | Means                                                                                                                                    |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **blocking**  | Wrong behaviour, including evidence that shows it, a safety regression, the issue not done, or the gate failing.                         |
| **important** | Should be fixed before merge but is not a bug, such as a missing spec for a real case, or planned evidence missing with no sound reason. |
| **nit**       | Style or taste.                                                                                                                          |

### Post the round

Post **one** PR comment in this shape. `present` reads these comments to decide whether review has
ended and to show what review hardened, so keep to it:

```markdown
## Review round N

1. **blocking**: **What is wrong, in one sentence.** `path/to/file.ts:42`, and why it matters.
2. **important**: **What is wrong.** Where, and why.
3. **nit**: **What could be better.** Where.

Count: 1 blocking, 1 important, 1 nit.
```

- **One numbered item per finding**, numbered straight through the round, never restarting for each
  rating. The rating comes first, in bold, then a bold one-sentence summary, then the file and line.
- **The `Count:` line comes last**, with every rating in this order, zeros included. `present`
  refuses a round whose blocking or important count does not match the findings it reads.
- **A round with no findings** says so in a sentence, then `Count: 0 blocking, 0 important, 0 nits.`

## As the author, after a round with blocking or important findings

1. Fix every blocking and important finding, or reply saying why it is declined.
2. Run the gate (see [open-pr](../open-pr/SKILL.md), step 1) and push.
3. Capture again only what `tools/showcase/present.sh stale <pr>` lists, with the commands it
   prints, and capture any item the reviewer added to the plan.
4. Post one comment answering the round, with an item per finding, numbered as in the round:

   ```markdown
   ## Round N addressed

   1. **Fixed.** What changed, in one sentence.
   2. **Declined.** Why.
   3. **Left.** Why it stays.
   ```

   Open each answer with `**Fixed.**`, `**Partly fixed.**`, `**Declined.**` or `**Left.**`. Keep
   the words blocking, important and nit out of an answer's first line, even as ordinary words:
   `present` reads one there as the answer's rating and matches it to the wrong finding.

5. After round 1 or 2, start the next round. After round 3, review has ended once every blocking
   and important finding is answered `**Fixed.**`: go to [Present the PR](#present-the-pr).

## At the round-3 cap

Round 3 is the last round. Fix every blocking and important finding in it, and the cheap, clearly
right nits in the same pass, then answer it as above. Do not decline a round-3 finding into a
round 4. If one should not be fixed, ask the user, and review stays open until they decide:

- **They want it fixed**: fix it and answer `**Fixed.**`.
- **They want it left, or moved to an issue of its own**: open the issue if they want one, and
  answer `**Declined.**`, quoting their decision and naming the issue. `present` never runs past a
  declined finding, so this PR goes to merge without a deck.

When every blocking and important finding is answered fixed, `present` shows that review stopped
at the round-3 cap.

## Once a round finds only nits

Clean them up in one pass, with no further review round:

1. Fix each nit that is cheap and clearly right.
2. Leave a nit only if it was already declined for a sound reason, would widen the PR's scope, or is wrong.
3. Run the gate and push.
4. Post one comment headed `## Nits addressed`, with an item per nit, numbered as in the round and
   opening `**Fixed.**` or `**Left.**`, with why.

The PR is then ready to merge. Merging is the user's call: never merge your own PR.

## Present the PR

Once the loop has ended, with a round that found nothing, a `Nits addressed`, or an answered
round 3, build the deck with the [present](../present/SKILL.md) skill. Every PR whose review has
ended can be presented. A plan with no showcase still gives the story; with no plan, the deck
tells it from the PR body. Either way it shows the checks and what review hardened. If
`present.sh` says review has not ended, it names the round and why: fix the comment's format or
finish the loop, never present around it. Then, if a reel is wanted, make it with
`tools/showcase/reel.sh`, as that skill's last step says.
