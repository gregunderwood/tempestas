import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { NEVER, of, throwError, type Observable } from 'rxjs';
import {
  CalibrationWarningKind,
  type CalibrationProposal,
  type CalibrationProposalRequest,
  type ConfirmCalibrationsRequest,
  type SensorCalibration,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { findButton } from '../../testing/find-button';
import { CalibrationFlow, formatCountdown } from './calibration-flow';
import {
  SIM_ESP32,
  SIM_ESP32_READING,
  sensorNode,
  sensorReading,
} from './sensor-fixtures';
import { buildSensorRows } from './sensor-rows';

const ROWS = buildSensorRows(
  [sensorReading(), SIM_ESP32_READING],
  [sensorNode(), SIM_ESP32],
  [],
);

function proposal(
  overrides: Partial<CalibrationProposal> = {},
): CalibrationProposal {
  return {
    metric: 'temperature',
    windowMinutes: 1,
    reference: 'mean',
    from: '2026-12-21T12:00:00.000Z',
    to: '2026-12-21T12:01:00.000Z',
    referenceValue: 20.9,
    sensors: [
      {
        nodeId: 'sim-esp32',
        sensorId: 'scd4x-1',
        sampleCount: 6,
        rawMean: 20.6,
        currentOffset: null,
        proposedOffset: 0.3,
        warnings: [],
      },
      {
        nodeId: 'sim-pi',
        sensorId: 'scd4x-0',
        sampleCount: 6,
        rawMean: 21.2,
        currentOffset: null,
        proposedOffset: -0.3,
        warnings: [
          {
            kind: CalibrationWarningKind.Settling,
            message: 'Its gap to the reference moved 0.15 °C.',
          },
        ],
      },
    ],
    ...overrides,
  };
}

interface RenderedFlow {
  page: HTMLElement;
  flow: CalibrationFlow;
  proposals: CalibrationProposalRequest[];
  confirmations: ConfirmCalibrationsRequest[];
  confirmedEvents: number;
  render(): void;
}

function renderFlow(
  options: {
    proposeCalibrations?: () => Observable<CalibrationProposal>;
    confirmCalibrations?: () => Observable<SensorCalibration[]>;
    isFollower?: boolean;
  } = {},
): RenderedFlow {
  const proposals: CalibrationProposalRequest[] = [];
  const confirmations: ConfirmCalibrationsRequest[] = [];
  TestBed.configureTestingModule({
    imports: [CalibrationFlow],
    providers: [
      provideZonelessChangeDetection(),
      {
        provide: ApiService,
        useValue: {
          proposeCalibrations: (request: CalibrationProposalRequest) => {
            proposals.push(request);
            return (options.proposeCalibrations ?? (() => of(proposal())))();
          },
          confirmCalibrations: (request: ConfirmCalibrationsRequest) => {
            confirmations.push(request);
            return (options.confirmCalibrations ?? (() => of([])))();
          },
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(CalibrationFlow);
  fixture.componentRef.setInput('rows', ROWS);
  fixture.componentRef.setInput('isFollower', options.isFollower ?? false);
  const rendered: RenderedFlow = {
    page: fixture.nativeElement as HTMLElement,
    flow: fixture.componentInstance,
    proposals,
    confirmations,
    confirmedEvents: 0,
    render: () => {
      TestBed.tick();
      fixture.detectChanges();
    },
  };
  fixture.componentInstance.confirmed.subscribe(() => {
    rendered.confirmedEvents += 1;
  });
  fixture.detectChanges();
  return rendered;
}

function chooseBothSensors(rendered: RenderedFlow): void {
  for (const checkbox of rendered.page.querySelectorAll<HTMLInputElement>(
    'input[type="checkbox"]',
  )) {
    checkbox.click();
  }
  rendered.render();
}

function averageForOneMinute(rendered: RenderedFlow): void {
  rendered.flow.windowMinutes.set(1);
  chooseBothSensors(rendered);
  findButton(rendered.page, 'Start averaging').click();
  rendered.render();
  vi.advanceTimersByTime(60_000);
  rendered.render();
}

describe('CalibrationFlow', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('waits for two sensors in the medium before it averages', () => {
    const rendered = renderFlow();
    expect(findButton(rendered.page, 'Start averaging').disabled).toBe(true);

    chooseBothSensors(rendered);

    expect(findButton(rendered.page, 'Start averaging').disabled).toBe(false);
  });

  it('shows its progress while the server has readings to average, then asks for the proposal', () => {
    const rendered = renderFlow();
    rendered.flow.windowMinutes.set(1);
    chooseBothSensors(rendered);
    findButton(rendered.page, 'Start averaging').click();
    rendered.render();

    vi.advanceTimersByTime(30_000);
    rendered.render();
    expect(rendered.page.textContent).toContain('0:30 left of 1 minute');
    expect(
      rendered.page
        .querySelector('mat-progress-bar')
        ?.getAttribute('aria-valuenow'),
    ).toBe('50');
    expect(rendered.proposals).toEqual([]);

    vi.advanceTimersByTime(30_000);
    rendered.render();
    expect(rendered.proposals).toEqual([
      {
        metric: 'temperature',
        windowMinutes: 1,
        reference: 'mean',
        sensors: [
          { nodeId: 'sim-esp32', sensorId: 'scd4x-1' },
          { nodeId: 'sim-pi', sensorId: 'scd4x-0' },
        ],
      },
    ]);
  });

  it('asks against a trusted sensor when one is chosen', () => {
    const rendered = renderFlow();
    rendered.flow.windowMinutes.set(1);
    chooseBothSensors(rendered);
    rendered.flow.referenceKey.set('sim-pi/scd4x-0');
    findButton(rendered.page, 'Start averaging').click();
    vi.advanceTimersByTime(60_000);

    expect(rendered.proposals[0].reference).toEqual({
      nodeId: 'sim-pi',
      sensorId: 'scd4x-0',
    });
  });

  it('shows the proposed offsets and warnings, and says plainly the rules act on the corrected readings', () => {
    const rendered = renderFlow();
    averageForOneMinute(rendered);

    const shown = rendered.page.textContent ?? '';
    expect(shown).toContain('+0.30 °C');
    expect(shown).toContain('−0.30 °C');
    expect(shown).toContain('Its gap to the reference moved 0.15 °C.');
    expect(shown).toContain(
      'This changes the readings the heater and CO₂ rules act on',
    );
  });

  it('confirms exactly the offsets it showed', () => {
    const rendered = renderFlow();
    averageForOneMinute(rendered);

    findButton(rendered.page, 'Confirm offsets').click();
    rendered.render();

    expect(rendered.confirmations).toEqual([
      {
        metric: 'temperature',
        offsets: [
          { nodeId: 'sim-esp32', sensorId: 'scd4x-1', offset: 0.3 },
          { nodeId: 'sim-pi', sensorId: 'scd4x-0', offset: -0.3 },
        ],
      },
    ]);
    expect(rendered.confirmedEvents).toBe(1);
    expect(rendered.page.textContent).toContain('Offsets confirmed.');
  });

  it('cannot confirm an offset beyond its limit', () => {
    const beyond = proposal();
    beyond.sensors[0] = {
      ...beyond.sensors[0],
      proposedOffset: 6,
      warnings: [
        {
          kind: CalibrationWarningKind.BeyondLimit,
          message: 'Beyond the limit.',
        },
      ],
    };
    const rendered = renderFlow({ proposeCalibrations: () => of(beyond) });
    averageForOneMinute(rendered);

    expect(findButton(rendered.page, 'Confirm offsets').disabled).toBe(true);
  });

  it('goes back to choosing when the proposal is refused', () => {
    const rendered = renderFlow({
      proposeCalibrations: () => throwError(() => new Error('404')),
    });
    averageForOneMinute(rendered);

    expect(findButton(rendered.page, 'Start averaging')).toBeTruthy();
  });

  it('asks for nothing once cancelled', () => {
    const rendered = renderFlow({ proposeCalibrations: () => NEVER });
    rendered.flow.windowMinutes.set(1);
    chooseBothSensors(rendered);
    findButton(rendered.page, 'Start averaging').click();
    rendered.render();
    findButton(rendered.page, 'Cancel').click();
    vi.advanceTimersByTime(120_000);

    expect(rendered.proposals).toEqual([]);
  });

  it('starts nothing on a follower', () => {
    const rendered = renderFlow({ isFollower: true });
    chooseBothSensors(rendered);

    expect(findButton(rendered.page, 'Start averaging').disabled).toBe(true);
    expect(rendered.page.textContent).toContain(
      'Only the leader calibrates sensors.',
    );
  });
});

describe('formatCountdown', () => {
  it('counts down whole seconds, never below zero', () => {
    expect(formatCountdown(90_000)).toBe('1:30');
    expect(formatCountdown(1_200)).toBe('0:02');
    expect(formatCountdown(-5)).toBe('0:00');
  });
});
