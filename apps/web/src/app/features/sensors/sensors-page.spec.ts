import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import {
  CalibrationMethod,
  type CalibrationChange,
  type SensorCalibration,
  type SetCalibrationRequest,
  type SystemStatus,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { RealtimeService } from '../../core/realtime.service';
import {
  createFakeRealtime,
  pushCalibrations,
  type FakeRealtime,
} from '../../testing/fake-realtime';
import { findButton } from '../../testing/find-button';
import {
  SIM_ESP32,
  SIM_ESP32_READING,
  sensorCalibration,
  sensorNode,
  sensorReading,
} from './sensor-fixtures';
import { SensorsPage } from './sensors-page';

interface SentCalibration {
  nodeUuid: string;
  sensorId: string;
  metric: string;
  request?: SetCalibrationRequest;
}

interface RenderedPage {
  page: HTMLElement;
  realtime: FakeRealtime;
  setCalibrations: SentCalibration[];
  clearedCalibrations: SentCalibration[];
  changeRequestCount(): number;
  render(): void;
}

function change(overrides: Partial<CalibrationChange> = {}): CalibrationChange {
  return {
    nodeId: 'sim-pi',
    sensorId: 'scd4x-0',
    metric: 'temperature',
    oldOffset: null,
    newOffset: -0.3,
    method: CalibrationMethod.SameMedium,
    changedAt: '2026-12-21T12:00:00.000Z',
    ...overrides,
  } as CalibrationChange;
}

function renderSensorsPage(
  options: {
    calibrations?: SensorCalibration[];
    changes?: CalibrationChange[];
    status?: SystemStatus;
  } = {},
): RenderedPage {
  const realtime = createFakeRealtime();
  if (options.status) realtime.status.set(options.status);
  const setCalibrations: SentCalibration[] = [];
  const clearedCalibrations: SentCalibration[] = [];
  let changeRequests = 0;
  TestBed.configureTestingModule({
    imports: [SensorsPage],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      { provide: RealtimeService, useValue: realtime },
      {
        provide: ApiService,
        useValue: {
          fetchLatestReadings: () => of([sensorReading(), SIM_ESP32_READING]),
          fetchNodes: () => of([sensorNode(), SIM_ESP32]),
          fetchCalibrations: () => of(options.calibrations ?? []),
          fetchCalibrationChanges: () => {
            changeRequests += 1;
            return of(options.changes ?? []);
          },
          setCalibration: (
            nodeUuid: string,
            sensorId: string,
            metric: string,
            request: SetCalibrationRequest,
          ) => {
            setCalibrations.push({ nodeUuid, sensorId, metric, request });
            return of(sensorCalibration({ offset: request.offset }));
          },
          clearCalibration: (
            nodeUuid: string,
            sensorId: string,
            metric: string,
          ) => {
            clearedCalibrations.push({ nodeUuid, sensorId, metric });
            return of(undefined);
          },
          proposeCalibrations: () => of(),
          confirmCalibrations: () => of([]),
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(SensorsPage);
  const render = (): void => {
    TestBed.tick();
    fixture.detectChanges();
  };
  render();
  return {
    page: fixture.nativeElement as HTMLElement,
    realtime,
    setCalibrations,
    clearedCalibrations,
    changeRequestCount: () => changeRequests,
    render,
  };
}

function findLabelledButton(
  page: HTMLElement,
  label: string,
): HTMLButtonElement {
  const button = page.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  );
  if (!button) throw new Error(`No button labelled ${label}`);
  return button;
}

function typeOffset(rendered: RenderedPage, typed: string): void {
  const input = rendered.page.querySelector<HTMLInputElement>('form input');
  if (!input) throw new Error('No offset input');
  input.value = typed;
  input.dispatchEvent(new Event('input'));
  rendered.render();
}

describe('SensorsPage', () => {
  it('lists each sensor with its offset and how it was set', () => {
    const rendered = renderSensorsPage({
      calibrations: [sensorCalibration()],
    });

    const simPi = rendered.page.querySelector('[aria-label="Sim Pi scd4x-0"]');
    expect(simPi?.textContent).toContain('Offset −0.30 °C');
    expect(
      rendered.page.querySelector('[aria-label="Sim ESP32 scd4x-1"]'),
    ).toBeTruthy();
    expect(rendered.page.textContent).toContain('No offset');
  });

  it('sets an offset by hand, after saying the rules act on it', () => {
    const rendered = renderSensorsPage();
    findLabelledButton(
      rendered.page,
      'Set temperature offset of scd4x-0 by hand',
    ).click();
    rendered.render();
    expect(rendered.page.textContent).toContain(
      'This changes the readings the heater and CO₂ rules act on',
    );

    typeOffset(rendered, '-0.25');
    findButton(rendered.page, 'Save offset').click();
    rendered.render();

    expect(rendered.setCalibrations).toEqual([
      {
        nodeUuid: 'sim-pi-uuid',
        sensorId: 'scd4x-0',
        metric: 'temperature',
        request: { offset: -0.25 },
      },
    ]);
  });

  it('refuses an offset beyond its limit before sending it', () => {
    const rendered = renderSensorsPage();
    findLabelledButton(
      rendered.page,
      'Set temperature offset of scd4x-0 by hand',
    ).click();
    rendered.render();

    typeOffset(rendered, '12');

    expect(findButton(rendered.page, 'Save offset').disabled).toBe(true);
    expect(rendered.setCalibrations).toEqual([]);
  });

  it('asks before clearing an offset, then clears it', () => {
    const rendered = renderSensorsPage({
      calibrations: [sensorCalibration()],
    });
    findLabelledButton(
      rendered.page,
      'Clear temperature offset of scd4x-0',
    ).click();
    rendered.render();
    expect(rendered.clearedCalibrations).toEqual([]);

    findButton(rendered.page, 'Clear offset').click();
    rendered.render();

    expect(rendered.clearedCalibrations).toEqual([
      { nodeUuid: 'sim-pi-uuid', sensorId: 'scd4x-0', metric: 'temperature' },
    ]);
  });

  it('keeps the offset when the clear is called off', () => {
    const rendered = renderSensorsPage({
      calibrations: [sensorCalibration()],
    });
    findLabelledButton(
      rendered.page,
      'Clear temperature offset of scd4x-0',
    ).click();
    rendered.render();

    findButton(rendered.page, 'Keep it').click();
    rendered.render();

    expect(rendered.clearedCalibrations).toEqual([]);
    expect(rendered.page.textContent).not.toContain('Clear offset');
  });

  it('shows an offset another screen set, and fetches the changes again', () => {
    const rendered = renderSensorsPage();
    const changeRequestsBefore = rendered.changeRequestCount();

    pushCalibrations(rendered.realtime, {
      calibrations: [sensorCalibration({ offset: 0.4 })],
      changes: [change({ newOffset: 0.4 })],
    });
    rendered.render();

    expect(rendered.page.textContent).toContain('Offset +0.40 °C');
    expect(rendered.changeRequestCount()).toBe(changeRequestsBefore + 1);
  });

  it('lists the recent changes from old offset to new', () => {
    const rendered = renderSensorsPage({
      changes: [change({ oldOffset: 0.1, newOffset: -0.3 })],
    });

    expect(rendered.page.textContent).toContain(
      'temperature: +0.10 °C → −0.30 °C',
    );
  });

  it('offers no edits on a follower', () => {
    const rendered = renderSensorsPage({
      calibrations: [sensorCalibration()],
      status: { isLeading: false, leaderName: 'north-leader' } as SystemStatus,
    });

    expect(rendered.page.textContent).toContain(
      'changes are made, on north-leader.',
    );
    expect(
      rendered.page.querySelector('button[aria-label^="Set "]'),
    ).toBeNull();
    expect(
      rendered.page.querySelector('button[aria-label^="Clear "]'),
    ).toBeNull();
  });
});
