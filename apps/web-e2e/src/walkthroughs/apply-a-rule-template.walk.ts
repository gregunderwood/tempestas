import { removeDevicesNamedFrom } from '../stack/test-devices';
import {
  addRelayOnSimulatedPi,
  applyTemplateOnStack,
  requireZoneDrives,
} from '../support/stack-zones';
import {
  findApplyTemplateButton,
  findDialogButton,
  findDroppedDevicesPreview,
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

walkthrough({
  name: 'apply-a-rule-template',
  title: 'Applying a reviewed rule template to a zone',
  startAt: '/zones',
  prepare: async ({ stackApi }) => {
    await requireZoneDrives(stackApi, ZONE_SLUG, ['co2_generator']);
    await addRelayOnSimulatedPi(stackApi, {
      name: `${WALKTHROUGH_RELAY_PREFIX} pumphouse heater`,
      zoneSlug: PUMPHOUSE_SLUG,
      role: 'heater',
    });
  },
  cleanUp: async ({ stackApi }) => {
    // Approximate on a throwaway stack: the dev greenhouse's lights and exhaust_fan rules, which no role owns, are not put back.
    await applyTemplateOnStack(stackApi, ZONE_SLUG, STARTING_TEMPLATE);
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
        emphasis(findDroppedDevicesPreview),
        click(findDialogButton('Cancel')),
        caption('Cancelled, so nothing changed: the burner rule still runs.'),
        emphasis(findZoneRule(ZONE_NAME, 'CO₂ generator')),
      ],
    ),
    scene(
      'What it stops driving',
      'Each relay a template stops driving shows what applying it would do.',
      [
        click(findApplyTemplateButton(PUMPHOUSE_NAME)),
        click(findTemplateChoice(GREENHOUSE_CO2)),
        caption(
          'On the pumphouse, Greenhouse CO₂ would stop driving the heat, so it says the heater would be switched on, never off.',
        ),
        emphasis(findDroppedDevicesPreview),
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
