---
name: present
description: Build a Slides deck that tells a tempestas PR's story from its showcase plan and evidence, once review has ended, and post its link on the PR. Covers the storyboard, recapturing stale evidence, the narration, uploading the screenshots and video as deck assets, publishing the deck and the Presentation comment. Use after "Nits addressed", or when asked to present a PR or refresh its deck.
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
- there is no `storyboard.json` yet. One that exists may hold your edited narration: use `render`
  to rebuild the deck from it, or pass `--fresh` to rebuild it from the evidence and lose the edits.

Then it writes:

- `dist/showcase/<pr>/storyboard.json`: the scenes, each with its words on screen (12 at most), its
  narration, its evidence and its length;
- `dist/showcase/<pr>/deck/project/`: the deck files for the Slides type;
- `dist/showcase/<pr>/deck/media/` and `media.json`: the screenshots, stills and video to upload.

It reads the manifest in this checkout, or the PR's marked comments when there is none. It prints
evidence captured before head as **stale**, and any planned evidence it left out.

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

When a screenshot's detail is too small to read on its slide, crop it: save the crop in
`dist/showcase/<pr>/deck/media/`, upload it with the rest in step 5, and set the scene's
`content.focus` to `{ "url": "media/<file>", "alt": "…", "label": "…" }`. The slide then shows
the crop beside the phone shot.

## 4. Create the deck

Use the Artifact tool with the Slides type, once per PR:

- `type_url`: `https://claude.ai/artifact/8jTsAFQMFDb2oA8MsPJ2eL`
- `title`: `PR #<n>: <title>`, as in `deck.json`
- `auto_open`: `after_first_write`

First check for a default design system with the Artifact tool's `list`, `type: "Design System"`.
The deck keeps its own look from `deck.css`, so if there is one, tell the user the deck does not
use it.

On a rerun, reuse the deck linked from the PR's Presentation comment instead.

## 5. Upload the media as deck assets

Upload the files under `dist/showcase/<pr>/deck/media/` with `Artifact` publish, `url` the deck,
`asset: true` and `file_paths` (25 at most a call). A file outside your working directory needs a
call of its own, or a copy in your scratchpad first. Skip a video `media.json` marks
`"isUploadable": false`: it is over the 20 MB a slide can play, so its slide shows the picture and
links to the player.

Write the results to `dist/showcase/<pr>/deck/assets.json`, by file name:

```json
{ "a1518fa-20261202T072141Z-dashboard-desktop-before.png": "/_blob/3c3f448dc58117cf8d9da308a330648c" }
```

## 6. Render and publish the deck

```bash
tools/showcase/present.sh render <pr>
```

It renders the edited storyboard with the asset map: an uploaded picture by its `/_blob/` url, a
video on its poster, and anything not uploaded as an empty frame of the right size. Look at the
slides before publishing; render each to a PNG, or preview them as the Slides type's
`artifact-type/reference/viewer.md` says, and fix what reads badly in the storyboard, then render
again.

Publish with `url` the deck and `root` the folder that holds `project/` (copy it to your scratchpad
if it is outside your working directory). On a new deck the Slides type wants two calls: first
`file_path` its `project/deck.json` with `files` mapping `project/deck.css` and
`project/slides/cover.html` to themselves, then one call with every other `project/slides/<id>.html`.
Read one walkthrough or screenshot slide back to check its pictures are `/_blob/` urls.

On a rerun, `read` the deck first: someone may have edited it. Keep its `deck.json`'s
`createdOnFiles` (`render` writes a new one), keep any slide a person edited, and send only the
slides that changed, with the index only if the slides or their order did.

## 7. Post the Presentation comment

```bash
tools/showcase/present.sh comment <pr> <deck url>
```

It posts, or updates, the comment marked `<!-- showcase-presentation -->`, with the deck's link,
the stale and left-out evidence, and the note that the deck is private until it is shared from its
Share menu. Tell the user the same: only they can open the link until they share it.

## 8. Make the reel, if asked

A reel tells the same story without a presenter. Once the storyboard is final:

```bash
tools/showcase/reel.sh --local <pr>   # render it, then watch dist/showcase/<pr>/reel/player/reel.mp4
tools/showcase/reel.sh <pr>           # upload it and post the Reel comment
```

Details are in [docs/Showcase.md](../../../docs/Showcase.md#a-reel-that-plays-by-itself).
