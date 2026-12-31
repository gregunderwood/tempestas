import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { NEVER, of, throwError, type Observable } from 'rxjs';
import type { Device, SystemStatus } from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { RealtimeService } from '../../core/realtime.service';
import { createFakeRealtime, pushDevice } from '../../testing/fake-realtime';
import { findButton } from '../../testing/find-button';
import { device, heatTape } from '../zones/zone-fixtures';
import { DevicesPage } from './devices-page';

interface RenderedDevicesPage {
  page: HTMLElement;
  switchedDeviceIds: string[];
  devicesRequestCount(): number;
  pressAndRender(buttonText: string): void;
  pushAndRender(pushed: Device): void;
  showStatus(status: Partial<SystemStatus>): void;
  advanceAndRender(milliseconds: number): void;
}

function renderDevicesPage(
  answers: Observable<Device[]>[],
): RenderedDevicesPage {
  const realtime = createFakeRealtime();
  const switchedDeviceIds: string[] = [];
  let devicesRequests = 0;
  const recordSwitch = (deviceId: string): Observable<undefined> => {
    switchedDeviceIds.push(deviceId);
    return of(undefined);
  };
  TestBed.configureTestingModule({
    imports: [DevicesPage],
    providers: [
      provideZonelessChangeDetection(),
      {
        provide: ApiService,
        useValue: {
          fetchDevices: () => {
            devicesRequests += 1;
            return answers.shift() ?? NEVER;
          },
          turnOn: recordSwitch,
          turnOff: recordSwitch,
        },
      },
      { provide: RealtimeService, useValue: realtime },
    ],
  });
  const fixture = TestBed.createComponent(DevicesPage);
  fixture.detectChanges();
  const page = fixture.nativeElement as HTMLElement;
  return {
    page,
    switchedDeviceIds,
    devicesRequestCount: () => devicesRequests,
    pressAndRender: (buttonText) => {
      findButton(page, buttonText).click();
      TestBed.tick();
      fixture.detectChanges();
    },
    showStatus: (status) => {
      realtime.status.set(status as SystemStatus);
      TestBed.tick();
      fixture.detectChanges();
    },
    advanceAndRender: (milliseconds) => {
      vi.advanceTimersByTime(milliseconds);
      TestBed.tick();
      fixture.detectChanges();
    },
    pushAndRender: (pushed) => {
      vi.advanceTimersByTime(1);
      pushDevice(realtime, pushed);
      TestBed.tick();
      fixture.detectChanges();
    },
  };
}

const coolingDownHeater = (canTurnOnAt: string): Device =>
  device({ canTurnOn: false, canTurnOnAt });

const offline = (): Observable<Device[]> =>
  throwError(() => new Error('offline'));

describe('DevicesPage', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('says it could not load the devices when the first request fails', () => {
    const { page } = renderDevicesPage([offline()]);
    expect(page.textContent).toContain('Could not load the devices.');
  });

  it('keeps the devices but says so when refreshing them after a switch fails', () => {
    const { page, pressAndRender } = renderDevicesPage([
      of([device()]),
      offline(),
    ]);
    pressAndRender('Turn on');
    expect(page.textContent).toContain('Heater');
    expect(page.textContent).toContain(
      'Could not refresh the devices; the states below may be out of date.',
    );
  });

  it('turns an idle device on, then fetches the devices again', () => {
    const rendered = renderDevicesPage([
      of([device({ id: 'heater-id' })]),
      of([device({ id: 'heater-id', isOn: true })]),
    ]);
    rendered.pressAndRender('Turn on');
    expect(rendered.switchedDeviceIds).toEqual(['heater-id']);
    expect(rendered.devicesRequestCount()).toBe(2);
    expect(findButton(rendered.page, 'Turn on').disabled).toBe(true);
  });

  it('turns an energised device off, then fetches the devices again', () => {
    const rendered = renderDevicesPage([
      of([device({ id: 'heater-id', isOn: true })]),
      of([device({ id: 'heater-id' })]),
    ]);
    rendered.pressAndRender('Turn off');
    expect(rendered.switchedDeviceIds).toEqual(['heater-id']);
    expect(rendered.devicesRequestCount()).toBe(2);
    expect(findButton(rendered.page, 'Turn off').disabled).toBe(true);
  });

  it('offers to add a device and to edit each one', () => {
    const { page } = renderDevicesPage([of([device()])]);
    const buttons = [...page.querySelectorAll('button')].map((button) =>
      button.textContent?.trim(),
    );
    expect(buttons).toContain('Add device');
    expect(buttons).toContain('Edit');
  });

  it('shows the devices on a follower, but offers no change and says which controller to make it on', () => {
    const { page, showStatus } = renderDevicesPage([
      of([device({ isOn: true }), heatTape()]),
    ]);
    showStatus({ isLeading: false, leaderName: 'north-leader' });

    expect(page.textContent).toContain('Heater');
    expect(page.textContent).toContain('Heat tape');
    expect(page.textContent).toContain('changes are made, on north-leader.');
    for (const label of ['Add device', 'Turn on', 'Turn off', 'Edit']) {
      expect(page.textContent).not.toContain(label);
    }
    const automationToggles = [
      ...page.querySelectorAll<HTMLButtonElement>('mat-slide-toggle button'),
    ];
    expect(automationToggles.map((toggle) => toggle.disabled)).toEqual([
      true,
      true,
    ]);
  });

  it('says nothing of following on the leader', () => {
    const { page, showStatus } = renderDevicesPage([of([device()])]);
    showStatus({ isLeading: true });

    expect(page.textContent).not.toContain('follower');
    expect(findButton(page, 'Turn on').disabled).toBe(false);
  });

  it('counts a cooldown down to zero, then drops the line', () => {
    vi.setSystemTime(new Date('2026-12-27T07:05:20.506Z'));
    const { page, advanceAndRender } = renderDevicesPage([
      of([coolingDownHeater('2026-12-27T07:08:32.506Z')]),
    ]);
    expect(page.textContent).toContain('can restart in 3:12');
    expect(page.textContent).not.toContain('2026-12-27');

    advanceAndRender(1_000);
    expect(page.textContent).toContain('can restart in 3:11');

    advanceAndRender(191_000);
    expect(page.textContent).not.toContain('can restart');
  });

  it('shows no cooldown for an energised device', () => {
    vi.setSystemTime(new Date('2026-12-27T07:05:20.506Z'));
    const { page } = renderDevicesPage([
      of([device({ isOn: true, canTurnOnAt: '2026-12-27T07:08:32.506Z' })]),
    ]);
    expect(page.textContent).not.toContain('can restart');
  });

  it('shows a device added from another page without a reload', () => {
    const { page, pushAndRender } = renderDevicesPage([
      of([device()]),
      of([device(), heatTape()]),
    ]);
    pushAndRender(heatTape());
    expect(page.textContent).toContain('Heat tape');
  });
});
