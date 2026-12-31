import { test } from '@playwright/test';
import {
  buildClaimTheRelayLinesScenes,
  listGreenhouseBoardLoads,
  type CutOffChoice,
  type GreenhouseCutOffLevels,
} from '../support/claim-the-relay-lines';
import { demo, readDemoMachineName } from '../support/demo';

const MACHINE_NAME = readDemoMachineName(process.env['PTAH_BOX_URL']);
const CUT_OFF_CHOICES: readonly CutOffChoice[] = ['On', 'Off'];
// The owner's choices, with no default (docs/Safety.md): each load's level while its node is cut off.
const CUT_OFF_VARIABLES: Record<keyof GreenhouseCutOffLevels, string> = {
  hpsLights: 'TEMPESTAS_DEMO_HPS_CUT_OFF',
  mhLight: 'TEMPESTAS_DEMO_MH_CUT_OFF',
  exhaustFans: 'TEMPESTAS_DEMO_FANS_CUT_OFF',
};

function readCutOff(variable: string): CutOffChoice | null {
  const choice = process.env[variable];
  return CUT_OFF_CHOICES.find((cutOff) => cutOff === choice) ?? null;
}

function listUnchosenCutOffVariables(): string[] {
  return Object.values(CUT_OFF_VARIABLES).filter(
    (variable) => readCutOff(variable) === null,
  );
}

function readCutOffLevels(): GreenhouseCutOffLevels {
  return {
    hpsLights: readCutOff(CUT_OFF_VARIABLES.hpsLights) ?? 'Off',
    mhLight: readCutOff(CUT_OFF_VARIABLES.mhLight) ?? 'Off',
    exhaustFans: readCutOff(CUT_OFF_VARIABLES.exhaustFans) ?? 'Off',
  };
}

// Checked when the demo runs, not when it is listed, so listing the demos needs no choice.
test.beforeEach(() => {
  const unchosenVariables = listUnchosenCutOffVariables();
  if (unchosenVariables.length > 0) {
    throw new Error(
      `set ${unchosenVariables.join(', ')} to On or Off, the cut-off levels the owner chose, before claiming the lines`,
    );
  }
});

demo({
  name: 'claim-the-relay-lines',
  title: 'Claiming the relay lines, each with its cut-off level',
  startAt: '/devices',
  // Never recorded with a fallback level: the check above stops the run first.
  scenes: buildClaimTheRelayLinesScenes(
    MACHINE_NAME,
    listGreenhouseBoardLoads(readCutOffLevels()),
  ),
});
