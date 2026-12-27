import { test } from '@playwright/test';
import {
  buildClaimTheRelayLinesScenes,
  listGreenhouseBoardLoads,
  type CutOffChoice,
} from '../support/claim-the-relay-lines';
import { demo, readDemoBoxName } from '../support/demo';

const BOX_NAME = readDemoBoxName(process.env['PTAH_BOX_URL']);
// The owner's choice, with no default: fans on keep a cut-off greenhouse cool, off keep it warm in winter.
const FANS_CUT_OFF_VARIABLE = 'TEMPESTAS_DEMO_FANS_CUT_OFF';
const CUT_OFF_CHOICES: readonly CutOffChoice[] = ['On', 'Off'];

function readFansCutOff(): CutOffChoice | null {
  const choice = process.env[FANS_CUT_OFF_VARIABLE];
  return CUT_OFF_CHOICES.find((cutOff) => cutOff === choice) ?? null;
}

const fansCutOff = readFansCutOff();

// Checked when the demo runs, not when it is listed, so listing the demos needs no choice.
test.beforeEach(() => {
  if (fansCutOff === null) {
    throw new Error(
      `set ${FANS_CUT_OFF_VARIABLE} to On or Off, the fans' cut-off level the owner chose, before claiming the lines`,
    );
  }
});

demo({
  name: 'claim-the-relay-lines',
  title: 'Claiming the relay lines, each with its cut-off level',
  startAt: '/devices',
  // Never recorded without a choice: the check above stops the run first.
  scenes: buildClaimTheRelayLinesScenes(
    BOX_NAME,
    listGreenhouseBoardLoads(fansCutOff ?? 'Off'),
  ),
});
