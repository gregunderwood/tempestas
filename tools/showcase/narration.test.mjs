import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  NARRATION_FILE,
  applyNarration,
  describeOrphanedEdits,
  readNarratedStoryboard,
} from './narration.mjs';
import { buildStoryboard } from './storyboard.mjs';
import { buildInputs } from './storyboard-fixtures.mjs';

const DRAFT = buildStoryboard(buildInputs());
const EDITED_NARRATION =
  'Until now a node was configured by hand through the API, one call per line, and nobody was asked what each load does when it is cut off.';
const EDITED_HEADLINE = 'Configuring a node took hand-written API calls';
const THIRTEEN_WORDS =
  'one two three four five six seven eight nine ten eleven twelve thirteen';

function findScene(storyboard, sceneId) {
  return storyboard.scenes.find((scene) => scene.id === sceneId);
}

function writeShowcaseFolder(sceneEdits) {
  const showcaseDir = mkdtempSync(join(tmpdir(), 'narration-'));
  const paths = {
    storyboard: join(showcaseDir, 'storyboard.json'),
    narration: join(showcaseDir, NARRATION_FILE),
  };
  writeFileSync(paths.storyboard, JSON.stringify(DRAFT));
  if (sceneEdits) writeFileSync(paths.narration, JSON.stringify(sceneEdits));
  return paths;
}

describe('applying narration.json to a storyboard', () => {
  it('replaces a scene’s narration and headline by its id', () => {
    const { storyboard } = applyNarration(DRAFT, {
      problem: { narration: EDITED_NARRATION, onScreen: EDITED_HEADLINE },
    });
    const problem = findScene(storyboard, 'problem');
    assert.equal(problem.narration, EDITED_NARRATION);
    assert.equal(problem.onScreen, EDITED_HEADLINE);
  });

  it('flattens an edited narration as it does a drafted one', () => {
    const { storyboard } = applyNarration(DRAFT, {
      problem: {
        narration: '  Until now a node\n\nwas configured   by hand.\n',
      },
    });
    assert.equal(
      findScene(storyboard, 'problem').narration,
      'Until now a node was configured by hand.',
    );
  });

  it('times the edited scene by its new narration', () => {
    const { storyboard } = applyNarration(DRAFT, {
      problem: { narration: EDITED_NARRATION },
    });
    assert.ok(
      findScene(storyboard, 'problem').seconds >
        findScene(DRAFT, 'problem').seconds,
    );
  });

  it('replaces only the card fields an edit names, keeping the rest of the content', () => {
    const steps = ['Run the migration, then check the Nodes page.'];
    const { storyboard } = applyNarration(DRAFT, {
      next: { content: { steps } },
    });
    assert.deepEqual(findScene(storyboard, 'next').content, {
      ...findScene(DRAFT, 'next').content,
      steps,
    });
  });

  it('leaves a scene with no edit as drafted', () => {
    const { storyboard } = applyNarration(DRAFT, {
      problem: { narration: EDITED_NARRATION },
    });
    assert.deepEqual(
      findScene(storyboard, 'change'),
      findScene(DRAFT, 'change'),
    );
  });

  it('never changes the draft it is given', () => {
    const draftBefore = structuredClone(DRAFT);
    applyNarration(DRAFT, { problem: { narration: EDITED_NARRATION } });
    assert.deepEqual(DRAFT, draftBefore);
  });

  it('lists an edit whose scene is gone, and puts it on no slide', () => {
    const { storyboard, orphanedEdits } = applyNarration(DRAFT, {
      problem: { onScreen: EDITED_HEADLINE },
      'old-walkthrough': { onScreen: 'Words for a slide that is gone' },
    });
    assert.deepEqual(orphanedEdits, ['old-walkthrough']);
    assert.equal(storyboard.scenes.length, DRAFT.scenes.length);
    assert.ok(
      storyboard.scenes.every(
        (scene) => scene.onScreen !== 'Words for a slide that is gone',
      ),
    );
    assert.match(
      describeOrphanedEdits(orphanedEdits),
      /narration.json has edits for scenes the storyboard no longer has, so no slide shows them: old-walkthrough/,
    );
    assert.equal(describeOrphanedEdits([]), null);
  });

  it('refuses an edited headline over 12 words, naming its scene', () => {
    assert.throws(
      () => applyNarration(DRAFT, { change: { onScreen: THIRTEEN_WORDS } }),
      /narration.json gives these scenes more than 12 words on screen: change/,
    );
  });

  it('refuses an edit to anything but narration, onScreen and content', () => {
    assert.throws(
      () => applyNarration(DRAFT, { problem: { layout: 'title' } }),
      /edits layout on scene problem, but only narration, onScreen, content can be edited/,
    );
    assert.throws(
      () => applyNarration(DRAFT, { problem: { content: 'steps' } }),
      /a content that is not an object/,
    );
  });

  it('refuses a narration or headline that is not text, naming its scene', () => {
    assert.throws(
      () => applyNarration(DRAFT, { problem: { onScreen: 12 } }),
      /gives scene problem a value for onScreen that is not text/,
    );
    assert.throws(
      () => applyNarration(DRAFT, { change: { narration: ['words'] } }),
      /gives scene change a value for narration that is not text/,
    );
  });
});

describe('reading a storyboard with its narration', () => {
  it('applies narration.json beside storyboard.json', () => {
    const paths = writeShowcaseFolder({
      problem: { onScreen: EDITED_HEADLINE },
    });
    const { storyboard } = readNarratedStoryboard(paths);
    assert.equal(findScene(storyboard, 'problem').onScreen, EDITED_HEADLINE);
  });

  it('reads the draft as it is when there is no narration.json', () => {
    const { storyboard, orphanedEdits } = readNarratedStoryboard(
      writeShowcaseFolder(null),
    );
    assert.deepEqual(storyboard, DRAFT);
    assert.deepEqual(orphanedEdits, []);
  });
});
