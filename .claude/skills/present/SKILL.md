---
name: present
description: Build a deck that tells a tempestas PR's story from its showcase plan and evidence, once review has ended, publish it to the PR's media folder and post its link on the PR. Covers the storyboard, recapturing stale evidence, the narration, previewing and publishing the deck page, and the Presentation comment. Use after "Nits addressed", or when asked to present a PR or refresh its deck.
---

# Present a PR

The deck is for **developers and product owners**: about ten slides that take them from the
problem, through the change on screen and under the hood, to why it can be trusted and what review
hardened. It is built from the showcase plan and the evidence already on the PR, never from
anything made up. How the pieces fit is in [docs/Showcase.md](../../../docs/Showcase.md#presenting-a-pr).
Follow these steps in order.

## 1. Gather the evidence

```bash
tools/showcase/present.sh <pr>
```

It refuses to run until:

- the review loop has ended: the latest `Review round N` has no findings, or has no blocking or
  important finding and a later `Nits addressed` or round answer follows it. For the overnight
  runs it has also ended when the latest round is round 3 or later, is answered, and marks every
  blocking and important finding fixed; the verified slide then says "Review stopped at the round-3
  cap". A declined or unanswered blocking or important finding never ends review;
- every review round is readable. If it says a round holds a rating it could not read, fix the
  round's format or tell the user; never present around it;
- the `gate` check on GitHub has passed at the PR's head. If it has not, say so and stop;
- the head is pushed, with no uncommitted changes on its branch here;
- there is no `storyboard.json` yet. One that exists may hold your edited narration: use
  `publish --local` to rebuild the deck page from it, or pass `--fresh` to rebuild it from the
  evidence and lose the edits.

Then it writes:

- `dist/showcase/<pr>/storyboard.json`: the scenes, each with its words on screen (12 at most), its
  narration, its evidence and its length;
- `dist/showcase/<pr>/deck/index.html` and `deck.css`: the deck page, which links each screenshot,
  still and video straight from the PR's media folder.

It reads the manifest in this checkout, or the PR's marked comments when there is none. It prints
evidence captured before head as **stale**, any planned evidence it left out, and a warning for any
picture or video the media folder does not answer for.

## 2. Recapture stale evidence

Run each command it prints, from a clean checkout of the PR's head, with `AWS_PROFILE=wayfinder`.
They post fresh comments, so run step 1 again afterwards and check nothing is stale. Present does
not recapture by itself: capture is slow and uses the shared stacks. If the AWS sign-in has
expired, or you were asked not to recapture, say so and present what there is: each stale slide's
footer says when it was captured. If the PR says why a capture taken before head still shows head,
such as a later commit that does not touch the recorded flow, say that in the slide's narration.

## 3. Write the narration

The storyboard's narration is drafted from the plan, the PR body and the review comments. Rewrite
each scene's `narration` in `storyboard.json` for developers and product owners: what the slide
shows, why it matters, in plain sentences a presenter can say. Tighten `onScreen` too, and any card
text in `content` that reads badly: a finding's `problem`, `fix` and `location` (a finding that
names no file reads "the PR", so name what it is about, such as `#258 done-when`), and each `checks` lead on the
verified slide, which come straight from the PR body's bold leads. A lead that names what a check
guards against ("A spec that proves nothing") reads like a defect on screen; say what was checked
instead. Keep `onScreen` to 12 words; the render refuses more. Never add a claim the evidence does
not show: a safety proof marked not shown stays planned. A bench proof counts only from a
"Verified locally" bullet that opens `Bench run on <host>:` (bold allowed) for a proof naming that
host, and a spec proof only from the red-green spec at exactly its path; ask the author to add the
lead rather than reading a proof from prose.

When a screenshot's detail is too small to read on its slide, crop it: download the shot from its
url, save the crop in `dist/showcase/<pr>/deck/media/`, and set the scene's `content.focus` to
`{ "url": "media/<file>", "alt": "…", "label": "…" }`. The slide then shows the crop beside the
phone shot, and `publish` uploads the crop with the page.

## 4. Look at the deck

```bash
tools/showcase/present.sh publish --local <pr>
```

It renders the edited storyboard into `dist/showcase/<pr>/deck/index.html` and uploads and posts
nothing. Open the page in a browser, or shoot it with Playwright, and step through every slide: the
arrow keys or a swipe move between slides, and N shows the speaker notes. Fix what reads badly in
the storyboard, then render again.

## 5. Publish the deck

```bash
AWS_PROFILE=wayfinder tools/showcase/present.sh publish <pr>
```

It refuses a storyboard built before the PR's head. It renders the page again, uploads `index.html`,
`deck.css` and any crops in `media/` to `pr/<pr>/deck/` in the PR media bucket, and posts, or
updates, the comment marked `<!-- showcase-presentation -->` with the deck's link and the stale
and left-out evidence. A rerun replaces the deck under the same URL and updates the same comment.

Open the link from the comment to check the published deck: every picture shows, and the
walkthrough slide plays its video. Anyone who can read the PR can open it.

## 6. Make the reel, if asked

A reel tells the same story without a presenter. Once the storyboard is final:

```bash
tools/showcase/reel.sh --local <pr>   # render it, then watch dist/showcase/<pr>/reel/player/reel.mp4
tools/showcase/reel.sh <pr>           # upload it and post the Reel comment
```

Details are in [docs/Showcase.md](../../../docs/Showcase.md#a-reel-that-plays-by-itself).
