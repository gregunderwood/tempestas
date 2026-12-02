import { removeDevicesNamedFrom } from './test-devices';

// Runs against tools/e2e-stack.sh: the simulated Pi takes its settings from the leader and answers a step later.
const SIMULATED_PI = 'sim-pi';
const DEVICE_NAME_PREFIX = 'E2E configured';
const FAN = `${DEVICE_NAME_PREFIX} fan`;
const FAN_PIN = 17;
const ANSWERED_WITHIN_MILLISECONDS = 20_000;

interface SensorSettings {
  kind: string;
}

interface NodeSummary {
  id: string;
  slug: string;
  capabilities: { gpio?: { pins: number[] } };
  configuration: {
    sensor: SensorSettings;
    lines: { pin: number; failsafe: number | null }[];
  };
}

interface StartingState {
  pins: number[];
  sensor: SensorSettings;
}

// A node claims only what it was last sent, so the spec sends sim-pi its starting pins and sensor back.
let startingState: StartingState = { pins: [], sensor: { kind: 'none' } };

function findConfigurationCard(): Cypress.Chainable<JQuery<HTMLElement>> {
  return cy.contains('mat-card', 'Relay lines');
}

function pressInConfigurationCard(label: string): void {
  findConfigurationCard().contains('button', label).click();
}

function findField(label: string): Cypress.Chainable<JQuery<HTMLElement>> {
  return cy.contains('mat-dialog-container mat-form-field', label);
}

function chooseOption(label: string, option: string): void {
  findField(label).find('mat-select').click();
  cy.contains('mat-option', option).click();
}

function removeTestDevices(): void {
  removeDevicesNamedFrom(DEVICE_NAME_PREFIX);
}

function findSimulatedPi(): Cypress.Chainable<NodeSummary> {
  return cy.request<NodeSummary[]>('/api/nodes').then(({ body: nodes }) => {
    const simulatedPi = nodes.find((node) => node.slug === SIMULATED_PI);
    if (!simulatedPi) throw new Error(`${SIMULATED_PI} is not admitted`);
    return simulatedPi;
  });
}

function rememberStartingState(): void {
  findSimulatedPi().then(({ capabilities, configuration }) => {
    startingState = {
      pins: capabilities.gpio?.pins ?? [],
      sensor: configuration.sensor,
    };
  });
}

function sendStartingPinsAndSensorBack(): void {
  removeTestDevices();
  startingState.pins.forEach((pin) =>
    cy.request('POST', '/api/devices', {
      nodeId: SIMULATED_PI,
      name: `${DEVICE_NAME_PREFIX} restore ${pin}`,
      gpio: pin,
      onLevel: 1,
      isOnWhenCutOff: false,
      onDelayDuration: 0,
    }),
  );
  findSimulatedPi().then(({ id }) => {
    cy.request('PUT', `/api/nodes/${id}`, {
      sensorSettings:
        startingState.sensor.kind === 'none' ? null : startingState.sensor,
    });
  });
  findSimulatedPi().then(({ id, configuration }) => {
    cy.request('POST', `/api/nodes/${id}/configuration`, {
      sensor: configuration.sensor,
      lines: configuration.lines.map(({ pin, failsafe }) => ({
        pin,
        failsafe,
      })),
    });
  });
  cy.visit(`/nodes/${SIMULATED_PI}`);
  cy.contains('mat-card', 'Relay lines', {
    timeout: ANSWERED_WITHIN_MILLISECONDS,
  }).should('contain.text', 'up to date');
  removeTestDevices();
}

describe('Configuring a node from its page', () => {
  before(() => {
    removeTestDevices();
    rememberStartingState();
    cy.request('POST', '/api/devices', {
      nodeId: SIMULATED_PI,
      name: FAN,
      gpio: FAN_PIN,
      onLevel: 0,
      onDelayDuration: 0,
    });
  });
  after(sendStartingPinsAndSensorBack);

  it('will not send until each load has a cut-off choice', () => {
    cy.visit(`/nodes/${SIMULATED_PI}`);

    findConfigurationCard().should('contain.text', FAN);
    findConfigurationCard().should('contain.text', 'cut-off choice not made');
    findConfigurationCard()
      .contains('button', 'Send to node')
      .should('be.disabled');
    findConfigurationCard().should('contain.text', `${FAN}.`);
  });

  it('takes the cut-off choice from the device form', () => {
    cy.visit('/devices');
    cy.contains('mat-card', FAN).contains('button', 'Edit').click();

    chooseOption('While the node is cut off', 'Off');
    cy.get('mat-dialog-container').contains('button', 'Save').click();
    cy.get('mat-dialog-container').should('not.exist');

    cy.visit(`/nodes/${SIMULATED_PI}`);
    findConfigurationCard().should(
      'contain.text',
      'off while cut off, held high',
    );
  });

  it('sets the sensor, which sends nothing yet', () => {
    cy.visit(`/nodes/${SIMULATED_PI}`);
    pressInConfigurationCard('Edit sensor');

    chooseOption('Sensor', 'Simulated');
    findField('Sample every').find('input').clear().type('10');
    cy.get('mat-dialog-container').contains('button', 'Save').click();

    cy.get('mat-dialog-container').should('not.exist');
    findConfigurationCard().should(
      'contain.text',
      'Simulated sensor: every 10 s',
    );
  });

  it('asks first, sends what it showed, and follows the node to up to date', () => {
    cy.visit(`/nodes/${SIMULATED_PI}`);
    pressInConfigurationCard('Send to node');

    findConfigurationCard().should(
      'contain.text',
      `Claims BCM ${FAN_PIN} (${FAN}): off while cut off, held high.`,
    );
    findConfigurationCard().should(
      'contain.text',
      `${FAN} runs from power-on until the agent claims its pin`,
    );
    findConfigurationCard().should('contain.text', 'restarts the agent');
    pressInConfigurationCard('Send');

    cy.contains('mat-card', 'Relay lines', {
      timeout: ANSWERED_WITHIN_MILLISECONDS,
    }).should('contain.text', 'up to date');
    findConfigurationCard().should('contain.text', ': accepted');
  });
});
