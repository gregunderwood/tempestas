import type { Locator, Page } from '@playwright/test';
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
import { findDialog, findField } from './dialog';
import { findConfigurationCard } from './simulated-pi';

export type CutOffChoice = 'On' | 'Off';

export interface RelayLoad {
  name: string;
  roleLabel: string;
  pin: number;
  onLevelLabel: string;
  cutOff: CutOffChoice;
  wiring: string;
  cutOffReason: string;
}

const NO_ROLE_LABEL = 'None';
const ACTIVE_LOW_LABEL = 'Low (0)';
const ACTIVE_HIGH_LABEL = 'High (1)';
const ENERGISED_WORD = 'ON';
const IDLE_WORD = 'off';
const SEND_ANSWERED_WITHIN_MILLISECONDS = 60_000;

export interface GreenhouseCutOffLevels {
  hpsLights: CutOffChoice;
  mhLight: CutOffChoice;
  exhaustFans: CutOffChoice;
}

const LIGHTS_CUT_OFF_REASONS: Record<CutOffChoice, string> = {
  On: 'On while cut off: the plants keep their light until the server is back.',
  Off: 'Off while cut off: lights left on with nothing to turn them off would break the dark period.',
};

const FANS_CUT_OFF_REASONS: Record<CutOffChoice, string> = {
  On: 'On while cut off: a greenhouse cut off from the server is not left to overheat.',
  Off: 'Off while cut off: a greenhouse cut off from the server is not chilled in winter.',
};

// The greenhouse board as docs/Hardware.md wires it; BCM 12, its spare, stays unclaimed.
export function listGreenhouseBoardLoads(
  cutOffLevels: GreenhouseCutOffLevels,
): RelayLoad[] {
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
      wiring: 'The MH light has its own relay on BCM 26, which is active-high.',
      cutOffReason: LIGHTS_CUT_OFF_REASONS[cutOffLevels.mhLight],
    },
    {
      name: 'Exhaust fans',
      roleLabel: 'Exhaust fan',
      pin: 20,
      onLevelLabel: ACTIVE_LOW_LABEL,
      cutOff: cutOffLevels.exhaustFans,
      wiring: 'The exhaust fans are on BCM 20, on an active-low relay.',
      cutOffReason: FANS_CUT_OFF_REASONS[cutOffLevels.exhaustFans],
    },
    {
      name: 'CO₂',
      roleLabel: NO_ROLE_LABEL,
      pin: 16,
      onLevelLabel: ACTIVE_LOW_LABEL,
      cutOff: 'Off',
      wiring:
        'The CO₂ channel is on BCM 16, active-low. It is claimed dark: no role, so no zone rule can ever drive it.',
      cutOffReason: 'Off while cut off: the burner never lights on its own.',
    },
  ];
}

export function buildClaimTheRelayLinesScenes(
  nodeName: string,
  loads: readonly RelayLoad[],
): Scene[] {
  return [
    ...loads.map((load, position) =>
      buildAddLoadScene(nodeName, load, position === 0),
    ),
    buildManualScene(loads),
    buildSendScene(nodeName),
    buildTestScene(loads),
  ];
}

function buildAddLoadScene(
  nodeName: string,
  load: RelayLoad,
  isFirst: boolean,
): Scene {
  return scene(
    `Add the ${load.name}`,
    'A device names the pin, what on means for its relay, and what it does while cut off.',
    [
      ...(isFirst ? [introduceTheLoads(nodeName)] : []),
      click(pageButton('Add device')),
      type(dialogInput('Name'), load.name),
      choose('Node', nodeName),
      choose('Role', load.roleLabel),
      caption(load.wiring),
      choose('GPIO pin', String(load.pin)),
      choose('On level', load.onLevelLabel),
      caption(load.cutOffReason),
      choose('While the node is cut off', load.cutOff),
      click(dialogButton('Add device')),
    ],
  );
}

function introduceTheLoads(nodeName: string): Step {
  return caption(
    `${nodeName} drives its loads through relays. Each load becomes a device, in the node’s zone unless another is chosen.`,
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
    'Nothing is claimed until the node is sent its configuration and confirms it.',
    [
      click(linkTo('/nodes'), { navigates: true }),
      click(linkTo(`/nodes/${nodeName}`), { navigates: true }),
      click(configurationButton('Send to node')),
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
        'A device reads ON only once the node has read its pin back at the on level.',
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

function pageButton(label: string): (page: Page) => Locator {
  return (page) => page.locator('button').filter({ hasText: label }).first();
}

function dialogInput(label: string): (page: Page) => Locator {
  return (page) => findField(page, label).locator('input');
}

function dialogButton(label: string): (page: Page) => Locator {
  return (page) =>
    findDialog(page).locator('button').filter({ hasText: label });
}

function deviceCards(page: Page): Locator {
  return page.locator('.temp-cards');
}

function deviceCard(name: string): (page: Page) => Locator {
  return (page) => page.locator('mat-card').filter({ hasText: name });
}

function deviceState(name: string): (page: Page) => Locator {
  return (page) => deviceCard(name)(page).locator('mat-card-content strong');
}

function deviceCardButton(
  name: string,
  label: string,
): (page: Page) => Locator {
  return (page) =>
    deviceCard(name)(page).locator('button').filter({ hasText: label });
}

function automationToggle(name: string): (page: Page) => Locator {
  return (page) => deviceCard(name)(page).locator('mat-slide-toggle button');
}

function linkTo(path: string): (page: Page) => Locator {
  return (page) => page.locator(`a[href="${path}"]`).first();
}

function configurationButton(label: string): (page: Page) => Locator {
  return (page) =>
    findConfigurationCard(page)
      .locator('button')
      .filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) });
}

function confirmation(page: Page): Locator {
  return findConfigurationCard(page).locator('.confirm');
}

function configurationStatus(page: Page): Locator {
  return findConfigurationCard(page).locator('mat-card-subtitle');
}
