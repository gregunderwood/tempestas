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
- there is no `storyboard.json` yet. One that exists is a draft: use `publish --local` to render
  the deck page from it, or pass `--fresh` to rebuild it from the evidence, which is how new
  evidence gets in. Neither touches `narration.json`, so your words are kept.

Then it writes:

- `dist/showcase/<pr>/storyboard.json`: the drafted scenes, each with its id, its words on screen
  (12 at most), its narration, its evidence and its length. Never edit it: `--fresh` rewrites it;
- `dist/showcase/<pr>/deck/index.html` and `deck.css`: the deck page, with any `narration.json`
  applied, which links each screenshot, still and video straight from the PR's media folder.

For a PR whose body says `Part of #N` rather than `Closes #N`, add `--plan <file>`, the plan saved
with `node tools/showcase/plan-comment.mjs read <issue>`, or the deck has no story to tell from.

It reads the manifest in this checkout, or the PR's marked comments when there is none. Each
`terminal` item becomes a See it slide: its video beside the command and how it exited, or, with
no video, its still beside the end of its transcript. The reel plays it as a clip. It prints
as **stale** the evidence a commit since its capture changed a file of, with why, any planned
evidence it left out, and a warning for any picture or video the media folder does not answer for.
Evidence captured before head that nothing since has touched stays current.

To look at the deck before review ends, `tools/showcase/present.sh <pr> --draft` skips the review
and gate checks, and `tools/showcase/present.sh publish --draft <pr>` uploads the page, unvoiced, to
the PR's `deck-draft` folder without posting anything. A draft is never the PR's deck: publish
refuses it, and gathering again once review ends replaces it.

## 2. Recapture stale evidence

Run each command it prints, from a clean checkout of the PR's head, with `AWS_PROFILE=wayfinder`.
They post fresh comments, so run step 1 again afterwards and check nothing is stale. Present does
not recapture by itself: capture is slow and uses the shared stacks. If the AWS sign-in has
expired, or you were asked not to recapture, say so and present what there is: each stale slide's
footer says when it was captured.

## 3. Write the narration

The storyboard's narration is drafted from the plan, the PR body and the review comments. Write
your words in `dist/showcase/<pr>/narration.json`, keyed by the scene's `id` from
`storyboard.json`, holding only the scenes you change and only `narration`, `onScreen` or `content`:

```json
{
  "problem": { "narration": "…", "onScreen": "…" },
  "review": { "content": { "findings": [ … ] } }
}
```

An edit's `content` replaces only the card fields it names. Every render, `--fresh` included,
applies the file, and one whose scene id is gone is printed as a warning and shown on no slide:
move it to the scene's new id or delete it.

Rewrite each scene's `narration` for developers and product owners: what the slide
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
url, save the crop in `dist/showcase/<pr>/deck/crops/`, and set the scene's `content.focus` to
`{ "url": "crops/<file>", "alt": "…", "label": "…" }` in `narration.json`. The slide then shows the crop beside the
phone shot, and `publish` uploads the crop with the page.

## 4. Look at the deck

```bash
tools/showcase/present.sh publish --local <pr>
```

It voices each slide's narration with Amazon Polly into `dist/showcase/<pr>/deck/narration/`, then
renders the storyboard with `narration.json` applied into `dist/showcase/<pr>/deck/index.html`, and
uploads and posts nothing. Without an AWS sign-in it warns and renders the deck muted. Open the page in a browser, or shoot it with Playwright, and step through every slide: the
arrow keys or a swipe move between slides, and N shows the speaker notes. Fix what reads badly in
`narration.json`, then render again.

## 5. Publish the deck

```bash
AWS_PROFILE=wayfinder tools/showcase/present.sh publish <pr>
```

It refuses a storyboard built before the PR's head. It voices any slide whose words have no clip
yet, reusing the clips already published, renders the page again, uploads `index.html`, `deck.css`,
any crops in `crops/` and the clips in `narration/` to `pr/<pr>/deck/` in the PR media bucket, and posts, or
updates, the comment marked `<!-- showcase-presentation -->` with the deck's link and the stale
and left-out evidence. A rerun replaces the deck under the same URL and updates the same comment.

Open the link from the comment to check the published deck: every picture shows, the
walkthrough slide plays its video, and Play all reads the deck through. Anyone who can read the PR
can open it.

### The narration's voice and cost

Each run prints the voice, the clips voiced and reused, and the characters sent to Polly with
their cost. The voice is Ruth, a neural en-US voice, at $16 a million characters: a first publish
of a ten-slide deck costs a few cents, and a republish with no narration edits costs nothing. To
change the voice, set `POLLY_VOICE` in `tools/showcase/narration-audio.mjs` to another neural voice
and publish again; every slide is then voiced again. Details are in
[docs/Showcase.md](../../../docs/Showcase.md#spoken-narration).

## 6. Make the reel, if asked

A reel tells the same story without a presenter, with the same `narration.json` applied and the
deck's clips as its soundtrack, each part held until its clip ends. Once the narration is final:

```bash
tools/showcase/reel.sh --local <pr>   # render it, then watch dist/showcase/<pr>/reel/player/reel.mp4
tools/showcase/reel.sh <pr>           # upload it and post the Reel comment
```

Details are in [docs/Showcase.md](../../../docs/Showcase.md#a-reel-that-plays-by-itself).
