import {
  findFreePinOnSimulatedPi,
  SIMULATED_PI,
} from '../support/simulated-pi';
import type { StackApi } from '../support/stack';
import { removeDevicesNamedFrom } from '../stack/test-devices';
import {
  findApplyTemplateButton,
  findDialogButton,
  findRolesTurnedOff,
  findRuleChanges,
  findTemplateChoice,
  findTemplatePreview,
  findZoneCard,
  findZoneRule,
} from '../support/zone-templates';
import { caption, click, emphasis, scene, waitFor } from 'ptah/walkthrough';
import { walkthrough } from '../support/walkthrough';

const ZONE_NAME = 'Greenhouse';
const ZONE_SLUG = 'greenhouse';
const FROST_PROTECTION = 'Frost protection';
const GREENHOUSE_CO2 = 'Greenhouse CO₂';
const PUMPHOUSE_NAME = 'Pumphouse';
const PUMPHOUSE_SLUG = 'pumphouse';
const WALKTHROUGH_RELAY_PREFIX = 'Walkthrough';
const STARTING_TEMPLATE = 'greenhouse-co2';

interface ZoneSummary {
  id: string;
  slug: string;
  rulesConfig: { enabledRoles: string[] };
}

async function findZone(
  stackApi: StackApi,
  zoneSlug: string,
): Promise<ZoneSummary> {
  const zones = await stackApi.get<ZoneSummary[]>('/api/zones');
  const zone = zones.find((candidate) => candidate.slug === zoneSlug);
  if (!zone) throw new Error(`the stack has no ${zoneSlug} zone`);
  return zone;
}

function findGreenhouse(stackApi: StackApi): Promise<ZoneSummary> {
  return findZone(stackApi, ZONE_SLUG);
}

// The stack wires no relays to roles, so the warning would otherwise show only its no-relay line.
async function addPumphouseHeaterRelay(stackApi: StackApi): Promise<void> {
  const pumphouse = await findZone(stackApi, PUMPHOUSE_SLUG);
  await stackApi.post('/api/devices', {
    nodeId: SIMULATED_PI,
    zoneId: pumphouse.id,
    name: `${WALKTHROUGH_RELAY_PREFIX} pumphouse heater`,
    gpio: await findFreePinOnSimulatedPi(stackApi),
    onLevel: 1,
    onDelayDuration: 0,
    rulesEnabled: true,
    role: 'heater',
  });
}

// The template the dev database's greenhouse runs, so applying it again gives the greenhouse back what it drove.
async function requireGreenhouseRunsCo2(stackApi: StackApi): Promise<void> {
  const greenhouse = await findGreenhouse(stackApi);
  const ownedRoles = greenhouse.rulesConfig.enabledRoles.join(',');
  if (ownedRoles !== 'co2_generator') {
    throw new Error(
      `the walkthrough starts on a greenhouse that drives only its CO2 generator, not "${ownedRoles}"`,
    );
  }
}

// Approximate on a throwaway stack: the dev greenhouse's lights and exhaust_fan rules, which no role owns, are not put back.
async function applyGreenhouseCo2Again(stackApi: StackApi): Promise<void> {
  const greenhouse = await findGreenhouse(stackApi);
  await stackApi.post(`/api/zones/${greenhouse.id}/template`, {
    template: STARTING_TEMPLATE,
  });
}

walkthrough({
  name: 'apply-a-rule-template',
  title: 'Applying a reviewed rule template to a zone',
  startAt: '/zones',
  prepare: async ({ stackApi }) => {
    await requireGreenhouseRunsCo2(stackApi);
    await addPumphouseHeaterRelay(stackApi);
  },
  cleanUp: async ({ stackApi }) => {
    await applyGreenhouseCo2Again(stackApi);
    await removeDevicesNamedFrom(stackApi, WALKTHROUGH_RELAY_PREFIX);
  },
  scenes: [
    scene(
      'Look before applying',
      'A template shows every rule it sets before anything changes.',
      [
        caption(
          'A zone’s rules used to change only through SQL run on the leader. Now each zone offers reviewed templates.',
        ),
        emphasis(findZoneRule(ZONE_NAME, 'CO₂ generator')),
        click(findApplyTemplateButton(ZONE_NAME)),
        click(findTemplateChoice(FROST_PROTECTION)),
        caption(
          'Frost protection runs a heater and heat tape from the coldest probe, each with its own band.',
        ),
        emphasis(findTemplatePreview),
        caption(
          'Both turn on when the probes go quiet, so a dead sensor never leaves pipes to freeze.',
        ),
        caption(
          'It also says what it stops driving: here, the greenhouse’s CO₂ generator.',
        ),
        emphasis(findRolesTurnedOff),
        click(findDialogButton('Cancel')),
        caption('Cancelled, so nothing changed: the burner rule still runs.'),
        emphasis(findZoneRule(ZONE_NAME, 'CO₂ generator')),
      ],
    ),
    scene(
      'What it leaves running',
      'Each relay a template stops driving shows whether it is on now.',
      [
        click(findApplyTemplateButton(PUMPHOUSE_NAME)),
        click(findTemplateChoice(GREENHOUSE_CO2)),
        caption(
          'On the pumphouse, Greenhouse CO₂ would stop driving the heater and heat tape, so it says whether each relay is on now.',
        ),
        emphasis(findRolesTurnedOff),
        click(findDialogButton('Cancel')),
      ],
    ),
    scene(
      'Apply it',
      'Confirming saves the template and logs who applied it.',
      [
        click(findApplyTemplateButton(ZONE_NAME)),
        click(findTemplateChoice(FROST_PROTECTION)),
        click(findDialogButton(`Apply ${FROST_PROTECTION}`)),
        waitFor(findRuleChanges(ZONE_NAME), `${FROST_PROTECTION} applied`),
        caption(
          'The zone now runs Frost protection, pushed to every open page over the socket.',
        ),
        emphasis(findZoneRule(ZONE_NAME, 'Heater')),
        caption(
          'The log names the template, the address it came from and when.',
        ),
        emphasis(findRuleChanges(ZONE_NAME)),
        emphasis(findZoneCard(ZONE_NAME)),
      ],
    ),
  ],
});
