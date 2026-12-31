import type { Locator, Page } from '@playwright/test';
import { caption, click, emphasis, scene, waitFor } from 'ptah/walkthrough';
import type { StackApi } from '../support/stack';
import { SIMULATED_PI } from '../support/simulated-pi';
import { walkthrough } from '../support/walkthrough';

const SIMULATED_ESP32 = 'sim-esp32';
const SIMULATED_SENSORS = [SIMULATED_PI, SIMULATED_ESP32];
const SIMULATED_PI_SENSOR = 'scd4x-0';
const AVERAGING_TIMEOUT_MILLISECONDS = 90_000;

interface NodeSummary {
  id: string;
  slug: string;
}

interface CalibrationSummary {
  nodeId: string;
  sensorId: string;
  metric: string;
}

async function clearSimulatedCalibrations(stackApi: StackApi): Promise<void> {
  const nodes = await stackApi.get<NodeSummary[]>('/api/nodes');
  const calibrations =
    await stackApi.get<CalibrationSummary[]>('/api/calibrations');
  for (const calibration of calibrations) {
    const node = nodes.find((known) => known.slug === calibration.nodeId);
    if (!node || !SIMULATED_SENSORS.includes(node.slug)) continue;
    await stackApi.delete(
      `/api/nodes/${node.id}/calibrations/${calibration.sensorId}/${calibration.metric}`,
    );
  }
}

function findCard(page: Page, title: string): Locator {
  return page.locator('mat-card').filter({
    has: page.locator('mat-card-title', { hasText: title }),
  });
}

function sensorsCard(page: Page): Locator {
  return findCard(page, 'Sensors');
}

function flowCard(page: Page): Locator {
  return findCard(page, 'Calibrate in one medium');
}

function changesCard(page: Page): Locator {
  return findCard(page, 'Recent changes');
}

function sensorSection(sensorId: string): (page: Page) => Locator {
  return (page) =>
    sensorsCard(page).locator('section.sensor').filter({ hasText: sensorId });
}

function flowButton(label: string): (page: Page) => Locator {
  return (page) => flowCard(page).locator('button').filter({ hasText: label });
}

function flowSelect(label: string): (page: Page) => Locator {
  return (page) =>
    flowCard(page)
      .locator('mat-form-field')
      .filter({ has: page.locator('mat-label', { hasText: label }) })
      .locator('mat-select');
}

function option(label: string): (page: Page) => Locator {
  return (page) => page.locator('mat-option').filter({ hasText: label });
}

function sensorCheckboxes(page: Page): Locator {
  return flowCard(page).locator('fieldset.sensors');
}

function sensorCheckbox(sensorId: string): (page: Page) => Locator {
  return (page) =>
    sensorCheckboxes(page)
      .locator('mat-checkbox')
      .filter({ hasText: sensorId })
      .locator('input');
}

function proposalTable(page: Page): Locator {
  return flowCard(page).locator('table');
}

function safetyNote(page: Page): Locator {
  return flowCard(page).locator('.safety');
}

function nodeCalibrationLine(page: Page): Locator {
  return page.locator('p.calibration').first();
}

function nodeLink(sensorId: string): (page: Page) => Locator {
  return (page) => sensorSection(sensorId)(page).locator('h3 a');
}

function temperatureLine(sensorId: string): (page: Page) => Locator {
  return (page) =>
    sensorSection(sensorId)(page)
      .locator('li.metric')
      .filter({ hasText: 'Temperature' });
}

function clearButton(sensorId: string): (page: Page) => Locator {
  return (page) =>
    page.getByRole('button', {
      name: `Clear temperature offset of ${sensorId}`,
    });
}

function sensorsPageButton(label: string): (page: Page) => Locator {
  return (page) =>
    sensorsCard(page).locator('button').filter({ hasText: label });
}

walkthrough({
  name: 'calibrate-sensors',
  title: 'Calibrating sensors in one glass of water',
  startAt: '/sensors',
  prepare: ({ stackApi }) => clearSimulatedCalibrations(stackApi),
  cleanUp: ({ stackApi }) => clearSimulatedCalibrations(stackApi),
  scenes: [
    scene(
      'Two sensors, one climate, two answers',
      'Each simulated sensor reads the same air a little off.',
      [
        caption(
          'These two sensors sit in the same air, yet they disagree about its temperature.',
        ),
        emphasis(sensorsCard),
      ],
    ),
    scene(
      'Average them together',
      'The server averages what each sensor said over the window.',
      [
        caption(
          'Choose both, just as you would with probes in one glass of water.',
        ),
        click(sensorCheckbox(SIMULATED_PI_SENSOR)),
        click(sensorCheckbox('scd4x-1')),
        caption('Average them for a minute. On real probes, give it five.'),
        click(flowSelect('Average over')),
        click(option('1 minute')),
        click(flowButton('Start averaging')),
        waitFor(flowCard, 'every sensor should have read', {
          timelapse: true,
          timeoutMilliseconds: AVERAGING_TIMEOUT_MILLISECONDS,
        }),
      ],
    ),
    scene(
      'Review the proposed offsets',
      'Each offset brings its sensor to the mean of them all.',
      [
        caption(
          'Each sensor gets the offset that brings it to the mean of the two.',
        ),
        emphasis(proposalTable),
        caption(
          'Confirming changes the readings the heater and CO2 rules act on, and the page says so.',
        ),
        emphasis(safetyNote),
        click(flowButton('Confirm offsets')),
        waitFor(flowCard, 'Offsets confirmed'),
      ],
    ),
    scene(
      'The readings agree',
      'Every reading from now on is stored raw and corrected.',
      [
        waitFor(temperatureLine(SIMULATED_PI_SENSOR), 'Offset '),
        caption(
          'Both sensors now carry an offset, and from the next reading on they agree.',
        ),
        emphasis(sensorsCard),
        caption('Every change is kept, with the offset it replaced.'),
        emphasis(changesCard),
      ],
    ),
    scene(
      'The agent’s page shows its offset',
      "An agent's page says what offset each of its sensors carries.",
      [
        click(nodeLink(SIMULATED_PI_SENSOR), { navigates: true }),
        caption('The agent’s own page shows the offset too.'),
        emphasis(nodeCalibrationLine),
        click(
          (page) =>
            page.getByRole('link', { name: 'Calibrate on the Sensors page' }),
          {
            navigates: true,
          },
        ),
      ],
    ),
    scene(
      'Clear an offset by hand',
      'A clear asks first, since the rules act on the readings.',
      [
        click(clearButton(SIMULATED_PI_SENSOR)),
        caption(
          'Clearing one asks first, because it changes what the rules see.',
        ),
        click(sensorsPageButton('Clear offset')),
        waitFor(temperatureLine(SIMULATED_PI_SENSOR), 'No offset'),
        caption('That sensor is back to reading exactly what it measures.'),
        emphasis(temperatureLine(SIMULATED_PI_SENSOR)),
      ],
    ),
  ],
});
