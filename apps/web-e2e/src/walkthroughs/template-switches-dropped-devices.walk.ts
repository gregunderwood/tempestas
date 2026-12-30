import { removeDevicesNamedFrom } from '../stack/test-devices';
import {
  addRelayOnSimulatedPi,
  applyTemplateOnStack,
  requireZoneDrives,
} from '../support/stack-zones';
import type { StackApi } from '../support/stack';
import {
  findApplyTemplateButton,
  findDialogButton,
  findDroppedDevicesOutcome,
  findDroppedDevicesPreview,
  findDevicesWithNoRule,
  findRuleChanges,
  findTemplateChoice,
} from '../support/zone-templates';
import { caption, click, emphasis, scene, waitFor } from 'ptah/walkthrough';
import { walkthrough } from '../support/walkthrough';

const FROST_PROTECTION = 'Frost protection';
const GREENHOUSE_CO2 = 'Greenhouse CO₂';
const GREENHOUSE = { name: 'Greenhouse', slug: 'greenhouse' };
const PUMPHOUSE = { name: 'Pumphouse', slug: 'pumphouse' };
const RELAY_PREFIX = 'Demo';
const BURNER_NAME = `${RELAY_PREFIX} burner`;
const HEATER_NAME = `${RELAY_PREFIX} heater`;

// Switched on by hand, then kept on by the greenhouse's own rule, which by day calls for CO2.
async function startBurner(stackApi: StackApi): Promise<void> {
  const burnerId = await addRelayOnSimulatedPi(stackApi, {
    name: BURNER_NAME,
    zoneSlug: GREENHOUSE.slug,
    role: 'co2_generator',
  });
  await stackApi.post(`/api/devices/${burnerId}/on`, {});
  await stackApi.post('/api/rules/evaluate', {});
  const burner = await stackApi.get<{ isOn: boolean }>(
    `/api/devices/${burnerId}`,
  );
  if (burner.isOn) return;
  throw new Error(
    "the greenhouse's rule switched the burner off, as it does at night; record while it is between 06:30 and 18:30 in the zone, or set E2E_STACK_ZONE_TIMEZONE",
  );
}

walkthrough({
  name: 'template-switches-dropped-devices',
  title: 'A template switches off what it stops driving',
  startAt: '/zones',
  prepare: async ({ stackApi }) => {
    await requireZoneDrives(stackApi, GREENHOUSE.slug, ['co2_generator']);
    await requireZoneDrives(stackApi, PUMPHOUSE.slug, ['heater', 'heat_tape']);
    await startBurner(stackApi);
    await addRelayOnSimulatedPi(stackApi, {
      name: HEATER_NAME,
      zoneSlug: PUMPHOUSE.slug,
      role: 'heater',
    });
  },
  cleanUp: async ({ stackApi }) => {
    await applyTemplateOnStack(stackApi, GREENHOUSE.slug, 'greenhouse-co2');
    await applyTemplateOnStack(stackApi, PUMPHOUSE.slug, 'frost-protection');
    await removeDevicesNamedFrom(stackApi, RELAY_PREFIX);
  },
  scenes: [
    scene(
      'The burner goes off',
      'A template switches off what it stops driving, and says so first.',
      [
        caption('The greenhouse’s CO₂ burner is running, driven by its rule.'),
        click(findApplyTemplateButton(GREENHOUSE.name)),
        click(findTemplateChoice(FROST_PROTECTION)),
        caption(
          'Frost protection does not drive the burner, so applying it will switch the burner off.',
        ),
        emphasis(findDroppedDevicesPreview),
        click(findDialogButton(`Apply ${FROST_PROTECTION}`)),
        waitFor(findDroppedDevicesOutcome, `${BURNER_NAME} (CO₂ generator)`),
        caption(
          'The dialog stays open to name each device: the burner is off.',
        ),
        emphasis(findDroppedDevicesOutcome),
        click(findDialogButton('Close')),
        waitFor(
          findRuleChanges(GREENHOUSE.name),
          `${FROST_PROTECTION} applied`,
        ),
      ],
    ),
    scene(
      'Heat ends on',
      'A heater or heat tape is never switched off, so nothing freezes.',
      [
        caption('The pumphouse heater is resting, because it is warm enough.'),
        click(findApplyTemplateButton(PUMPHOUSE.name)),
        click(findTemplateChoice(GREENHOUSE_CO2)),
        caption(
          'Greenhouse CO₂ does not drive the heater. Left off with no rule, pipes could freeze, so it will be switched on.',
        ),
        emphasis(findDroppedDevicesPreview),
        click(findDialogButton(`Apply ${GREENHOUSE_CO2}`)),
        waitFor(findDroppedDevicesOutcome, `${HEATER_NAME} (Heater)`),
        caption('It is on now, and runs until somebody changes it.'),
        emphasis(findDroppedDevicesOutcome),
        click(findDialogButton('Close')),
        waitFor(findDevicesWithNoRule(PUMPHOUSE.name), `${HEATER_NAME}: ON`),
        caption(
          'The zone’s card keeps naming it, because no rule watches it now.',
        ),
        emphasis(findDevicesWithNoRule(PUMPHOUSE.name)),
      ],
    ),
  ],
});
