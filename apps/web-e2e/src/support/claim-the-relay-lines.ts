import {
  caption,
  choose,
  click,
  emphasis,
  scene,
  type,
  waitFor,
  type Scene,
  type Step,
} from 'ptah/walkthrough';
import {
  automationToggle,
  configurationButton,
  configurationStatus,
  confirmation,
  deviceCardButton,
  deviceCards,
  deviceState,
  dialogButton,
  dialogInput,
  linkTo,
  pageButton,
} from './page-targets';

export type CutOffChoice = 'On' | 'Off';

export interface RelayLoad {
  name: string;
  roleLabel: string;
  pin: number;
  onLevelLabel: string;
  cutOff: CutOffChoice;
}

export interface FirstRelayLoad extends RelayLoad {
  wiring: string;
  cutOffReason: string;
}

export interface RepeatRelayLoad extends RelayLoad {
  difference: string;
}

export type BoardLoads = readonly [FirstRelayLoad, ...RepeatRelayLoad[]];

const NO_ROLE_LABEL = 'None';
const ACTIVE_LOW_LABEL = 'Low (0)';
export const ACTIVE_HIGH_LABEL = 'High (1)';
const ENERGISED_WORD = 'ON';
const IDLE_WORD = 'off';
export const SEND_ANSWERED_WITHIN_MILLISECONDS = 60_000;
const ADD_SCENE_DESCRIPTION =
  'A device names the pin, what on means for its relay, and what it does while cut off.';

export interface GreenhouseCutOffLevels {
  hpsLights: CutOffChoice;
  mhLight: CutOffChoice;
  exhaustFans: CutOffChoice;
}

const LIGHTS_CUT_OFF_REASONS: Record<CutOffChoice, string> = {
  On: 'On while cut off: the plants keep their light until the server is back.',
  Off: 'Off while cut off: lights left on with nothing to turn them off would break the dark period.',
};

const FANS_DIFFERENCES: Record<CutOffChoice, string> = {
  On: 'The fans stay on when cut off, so the greenhouse is not left to overheat.',
  Off: 'The fans stay off when cut off, so a cold greenhouse is not chilled.',
};

// The greenhouse board as docs/Hardware.md wires it; BCM 12, its spare, stays unclaimed.
export function listGreenhouseBoardLoads(
  cutOffLevels: GreenhouseCutOffLevels,
): BoardLoads {
  return [
    {
      name: 'HPS lights',
      roleLabel: 'Lights',
      pin: 21,
      onLevelLabel: ACTIVE_LOW_LABEL,
      cutOff: cutOffLevels.hpsLights,
      wiring:
        'The two HPS lights run through a contactor on BCM 21, on an active-low relay.',
      cutOffReason: LIGHTS_CUT_OFF_REASONS[cutOffLevels.hpsLights],
    },
    {
      name: 'MH light',
      roleLabel: 'Lights',
      pin: 26,
      onLevelLabel: ACTIVE_HIGH_LABEL,
      cutOff: cutOffLevels.mhLight,
      difference: 'The MH light’s relay is active-high.',
    },
    {
      name: 'Exhaust fans',
      roleLabel: 'Exhaust fan',
      pin: 20,
      onLevelLabel: ACTIVE_LOW_LABEL,
      cutOff: cutOffLevels.exhaustFans,
      difference: FANS_DIFFERENCES[cutOffLevels.exhaustFans],
    },
    {
      name: 'CO₂',
      roleLabel: NO_ROLE_LABEL,
      pin: 16,
      onLevelLabel: ACTIVE_LOW_LABEL,
      cutOff: 'Off',
      difference: 'CO₂ has no role, so no rule can drive it.',
    },
  ];
}

export function buildClaimTheRelayLinesScenes(
  nodeName: string,
  loads: BoardLoads,
): Scene[] {
  return [
    ...buildAddLoadsScenes(nodeName, loads),
    buildSendScene(nodeName),
    buildTestScene(loads),
  ];
}

export function buildAddLoadsScenes(
  nodeName: string,
  loads: BoardLoads,
): Scene[] {
  const [firstLoad, ...repeatLoads] = loads;
  return [
    buildAddFirstLoadScene(nodeName, firstLoad),
    ...repeatLoads.map((load) => buildAddRepeatLoadScene(nodeName, load)),
    buildManualScene(loads),
  ];
}

function buildAddFirstLoadScene(nodeName: string, load: FirstRelayLoad): Scene {
  return scene(titleAddScene(load), ADD_SCENE_DESCRIPTION, [
    introduceTheLoads(nodeName),
    ...openAddDialog(nodeName, load),
    caption(load.wiring),
    ...chooseWiring(load),
    caption(load.cutOffReason),
    chooseCutOff(load),
    saveDevice(),
  ]);
}

// The caption comes last, so the frame held while it is read shows the pin and both levels.
function buildAddRepeatLoadScene(
  nodeName: string,
  load: RepeatRelayLoad,
): Scene {
  return scene(
    titleAddScene(load),
    ADD_SCENE_DESCRIPTION,
    [
      ...openAddDialog(nodeName, load),
      ...chooseWiring(load),
      chooseCutOff(load),
      caption(load.difference),
      saveDevice(),
    ],
    { fast: true },
  );
}

function titleAddScene(load: RelayLoad): string {
  return `Add the ${load.name}`;
}

function openAddDialog(nodeName: string, load: RelayLoad): Step[] {
  return [
    click(pageButton('Add device')),
    type(dialogInput('Name'), load.name),
    choose('Agent', nodeName),
    choose('Role', load.roleLabel),
  ];
}

function chooseWiring(load: RelayLoad): Step[] {
  return [
    choose('GPIO pin', String(load.pin)),
    choose('On level', load.onLevelLabel),
  ];
}

function chooseCutOff(load: RelayLoad): Step {
  return choose('While the agent is cut off', load.cutOff);
}

function saveDevice(): Step {
  return click(dialogButton('Add device'));
}

function introduceTheLoads(nodeName: string): Step {
  return caption(
    `${nodeName} drives its loads through relays. Each load becomes a device, in the agent’s zone unless another is chosen.`,
  );
}

function buildManualScene(loads: readonly RelayLoad[]): Scene {
  return scene(
    'Keep them manual',
    'The rules come later; until then only a person switches these loads.',
    [
      caption(
        'Each device starts under the zone’s rules. Turning Automation off leaves it to a person until the rules are set.',
      ),
      ...loads.map((load) => click(automationToggle(load.name))),
      emphasis(deviceCards),
    ],
  );
}

function buildSendScene(nodeName: string): Scene {
  return scene(
    `Send the lines to ${nodeName}`,
    'Nothing is claimed until the agent is sent its configuration and confirms it.',
    [
      click(linkTo('/nodes'), { navigates: true }),
      click(linkTo(`/nodes/${nodeName}`), { navigates: true }),
      click(configurationButton('Send to agent')),
      caption(
        'Before anything is sent, the page names every line it claims and what each risks.',
      ),
      emphasis(confirmation),
      click(configurationButton('Send')),
      waitFor(configurationStatus, 'up to date', {
        timelapse: true,
        timeoutMilliseconds: SEND_ANSWERED_WITHIN_MILLISECONDS,
      }),
      caption(
        `${nodeName} restarted its agent into the new settings and holds all four lines.`,
      ),
      emphasis(configurationStatus),
      click(linkTo('/devices'), { navigates: true }),
    ],
  );
}

function buildTestScene(loads: readonly RelayLoad[]): Scene {
  return scene(
    'Test each line',
    'Each load is switched on and off once from the Devices page, and left off.',
    [
      caption(
        'A device reads ON only once the agent has read its pin back at the on level.',
      ),
      ...loads.flatMap(switchOnAndOff),
      caption(
        'Every line is claimed with its cut-off level, tested, and left off and manual.',
      ),
      emphasis(deviceCards),
    ],
  );
}

function switchOnAndOff(load: RelayLoad): Step[] {
  return [
    click(deviceCardButton(load.name, 'Turn on')),
    waitFor(deviceState(load.name), ENERGISED_WORD),
    click(deviceCardButton(load.name, 'Turn off')),
    waitFor(deviceState(load.name), IDLE_WORD),
  ];
}
