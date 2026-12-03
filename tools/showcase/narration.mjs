// The presenter's words live in narration.json, by scene id, so present can rebuild storyboard.json as a pure draft without losing them.

import { existsSync, readFileSync } from 'node:fs';
import { countWords } from './markdown-text.mjs';
import {
  ON_SCREEN_WORDS_AT_MOST,
  addLength,
  limitNarration,
} from './storyboard.mjs';

export const NARRATION_FILE = 'narration.json';

const EDITABLE_FIELDS = ['narration', 'onScreen', 'content'];
const TEXT_FIELDS = ['narration', 'onScreen'];

export function applyNarration(storyboard, sceneEdits) {
  requireEditableFieldsOnly(sceneEdits);
  requireHeadlinesWithinLimit(sceneEdits);
  const sceneIds = new Set(storyboard.scenes.map((scene) => scene.id));
  return {
    storyboard: {
      ...storyboard,
      scenes: storyboard.scenes.map((scene) =>
        applySceneEdit(scene, sceneEdits[scene.id]),
      ),
    },
    orphanedEdits: Object.keys(sceneEdits).filter(
      (sceneId) => !sceneIds.has(sceneId),
    ),
  };
}

export function readNarration(narrationPath) {
  if (!existsSync(narrationPath)) return {};
  const sceneEdits = JSON.parse(readFileSync(narrationPath, 'utf8'));
  if (!isPlainObject(sceneEdits)) {
    throw new Error(
      `${NARRATION_FILE} must be an object of edits keyed by scene id`,
    );
  }
  return sceneEdits;
}

export function readNarratedStoryboard({ storyboard, narration }) {
  return applyNarration(
    JSON.parse(readFileSync(storyboard, 'utf8')),
    readNarration(narration),
  );
}

export function describeOrphanedEdits(orphanedEdits) {
  if (orphanedEdits.length === 0) return null;
  return `${NARRATION_FILE} has edits for scenes the storyboard no longer has, so no slide shows them: ${orphanedEdits.join(', ')}. Move each to its scene's new id, or delete it.`;
}

export function warnOfOrphanedEdits({ storyboard, orphanedEdits }) {
  const orphanedEditsWarning = describeOrphanedEdits(orphanedEdits);
  if (orphanedEditsWarning) console.warn(`warning: ${orphanedEditsWarning}`);
  return storyboard;
}

function applySceneEdit(scene, edit) {
  if (!edit) return scene;
  return addLength({
    ...scene,
    ...(edit.narration === undefined
      ? {}
      : { narration: limitNarration(edit.narration) }),
    ...(edit.onScreen === undefined ? {} : { onScreen: edit.onScreen }),
    content: { ...scene.content, ...edit.content },
  });
}

function requireEditableFieldsOnly(sceneEdits) {
  for (const [sceneId, edit] of Object.entries(sceneEdits)) {
    if (!isPlainObject(edit)) {
      throw new Error(
        `${NARRATION_FILE} gives scene ${sceneId} something other than an object of edits`,
      );
    }
    const uneditableFields = Object.keys(edit).filter(
      (field) => !EDITABLE_FIELDS.includes(field),
    );
    if (uneditableFields.length > 0) {
      throw new Error(
        `${NARRATION_FILE} edits ${uneditableFields.join(', ')} on scene ${sceneId}, but only ${EDITABLE_FIELDS.join(', ')} can be edited`,
      );
    }
    const nonTextFields = TEXT_FIELDS.filter(
      (field) => edit[field] !== undefined && typeof edit[field] !== 'string',
    );
    if (nonTextFields.length > 0) {
      throw new Error(
        `${NARRATION_FILE} gives scene ${sceneId} a value for ${nonTextFields.join(' and ')} that is not text`,
      );
    }
    if (edit.content !== undefined && !isPlainObject(edit.content)) {
      throw new Error(
        `${NARRATION_FILE} gives scene ${sceneId} a content that is not an object of card fields`,
      );
    }
  }
}

function requireHeadlinesWithinLimit(sceneEdits) {
  const wordyScenes = Object.entries(sceneEdits).filter(
    ([, edit]) =>
      edit.onScreen !== undefined &&
      countWords(edit.onScreen) > ON_SCREEN_WORDS_AT_MOST,
  );
  if (wordyScenes.length === 0) return;
  throw new Error(
    `${NARRATION_FILE} gives these scenes more than ${ON_SCREEN_WORDS_AT_MOST} words on screen: ${wordyScenes.map(([sceneId]) => sceneId).join(', ')}`,
  );
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
