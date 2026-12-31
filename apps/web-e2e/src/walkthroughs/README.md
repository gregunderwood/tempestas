# Walkthroughs

A walkthrough is a short, paced video of someone using the app, for a person rather than a test.
Each `*.walk.ts` here is one walkthrough. `ptah walkthrough <pr>` records the walkthrough items
in the PR's showcase plan on the e2e stack and posts each under its item's id, or only the ones
named after the PR number; `npx nx record-walkthroughs web-e2e` records them all locally into
`dist/showcase/walkthroughs/`. How the recorder works is in
the ptah showcase reference; what is tempestas's own is in
[docs/Showcase.md](../../../../docs/Showcase.md#paced-walkthroughs).

## Writing one

1. **Draft the clicks with codegen**, against a running stack. Start one that stays up with
   `tools/e2e-stack.sh --ui`, or run `npx nx serve server` and `npx nx serve web`, then:

   ```bash
   npx playwright codegen --channel chrome --viewport-size 1280,720 http://localhost:4230/nodes/sim-pi
   ```

   Click through the story once and keep the locators it writes.

2. **Turn them into scenes.** Each scene opens on a chapter card, so give it a title and a one-line
   description. Inside it, use only these verbs, from `ptah/walkthrough`, and `walkthrough()` from
   `../support/walkthrough.ts`:

   | Verb                                         | What it does                                                                                |
   | -------------------------------------------- | ------------------------------------------------------------------------------------------- |
   | `caption(text)`                              | Brings the next step's target into view, shows a caption clear of it, and holds it to read. |
   | `click(target, { navigates: true })`         | Glides the cursor to the target, rests, and clicks. Say when it moves to another page.      |
   | `type(target, text)`                         | Clicks the field and types at a human pace, or pastes long text.                            |
   | `choose(label, option)`                      | Opens the select labelled `label` in the open dialog and picks `option`.                    |
   | `waitFor(target, text, { timelapse: true })` | Waits until the target shows the text. A long wait is sped up under a "⏩ 8 s later" badge. |
   | `emphasis(target)`                           | Dims everything but the target and holds on it.                                             |

   A target is a function from the page to a locator, such as
   `(page) => page.getByRole('button', { name: 'Save' })`. Reuse the helpers in `../support`,
   such as `findConfigurationCard` and `findDialog`.

3. **Never write a wait.** Every pause, glide and hold comes from ptah's pacing.

4. **Put the stack back.** `prepare` and `cleanUp` take the stack's API, so a walkthrough sets up
   what it needs and leaves the simulated nodes as it found them, as the stack specs do.
   `preparePage` runs on the page before it opens, for a route such as holding back a report's
   first answer so its loading can be seen.

5. **Record it and watch it.** Check every caption reads before the next action, and look at the
   warnings: a scene over 30 s or a walkthrough over 3 minutes should be split, and a caption that
   covers what it describes needs its subject moved or the caption shortened.

Keep a walkthrough to one story of a minute or two. Name the file after the story, in kebab case:
the name is the walkthrough's id in the PR's evidence manifest. Never give it a demo's name: ptah
would then refuse to record the demo on a machine, and `tools/check-demo-names.sh` fails the gate.

## Demos on the dev machine

A demo is a walkthrough recorded on a real dev machine instead of the stack, for the install demo.
Demos live in [`../demos/`](../demos/) as `*.demo.ts`, use `demo()` from
`../support/demo.ts` with the same verbs, and have no `prepare` or `cleanUp`: they set
the machine up and leave it set up. Take the machine's name with
`readDemoMachineName(process.env['PTAH_BOX_URL'])` rather than writing it, since the e2e lint refuses
real host names. How to record one, and how the machine is checked, is in
[docs/Showcase.md](../../../../docs/Showcase.md#a-demo-on-the-dev-machine).
