import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { NEVER, of, throwError, type Observable } from 'rxjs';
import {
  ApiErrorCode,
  DeviceRole,
  type AppliedRuleTemplate,
  type DroppedDevice,
  type RuleTemplate,
  type Zone,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { findButton } from '../../testing/find-button';
import { ApplyTemplateDialog } from './apply-template-dialog';
import type { RelaysByRole } from './dropped-device-words';
import type { DeviceLine } from './zone-view';
import { RULE_TEMPLATES } from './rule-template-fixtures';
import { PUMPHOUSE } from './zone-fixtures';

const GREENHOUSE: Zone = {
  id: 'z-green',
  slug: 'greenhouse',
  displayName: 'Greenhouse',
  updatedAt: '2026-12-01T00:00:00.000Z',
  rulesConfig: {
    enabledRoles: [DeviceRole.Lights],
    sensorPolicy: { default: { source: 'mean' } },
    daylight: { start: '07:00', end: '17:00' },
    rules: {
      lights: {
        kind: 'daylight-thermostat',
        mode: 'heat',
        onAtC: 26,
        offAtC: 27,
        onStale: 'hold',
      },
    },
    timezone: 'America/Edmonton',
  },
};

const APPLIED = {
  zone: GREENHOUSE,
  droppedDevices: [],
} as unknown as AppliedRuleTemplate;

const DRIVES_THE_BURNER: Zone = {
  ...GREENHOUSE,
  rulesConfig: {
    ...GREENHOUSE.rulesConfig,
    enabledRoles: [DeviceRole.Co2Generator],
  },
};

const BURNER_SWITCHED_OFF: DroppedDevice = {
  deviceId: 'burner',
  deviceName: 'CO2 burner',
  role: DeviceRole.Co2Generator,
  outcome: 'switched-off',
  reason: null,
};

function buildApplied(droppedDevices: DroppedDevice[]): AppliedRuleTemplate {
  return { ...APPLIED, droppedDevices };
}

function buildRelay(name: string, isOn: boolean, isManual = false): DeviceLine {
  return {
    id: `relay-${name}`,
    name,
    nodeId: 'node-elantris',
    where: 'elantris · BCM 17',
    isOn,
    isManual,
    cooldownSeconds: null,
    outcome: null,
    hasFailed: false,
  };
}

interface DialogOptions {
  zone?: Zone;
  templates?: Observable<RuleTemplate[]>;
  apply?: Observable<AppliedRuleTemplate>;
  relaysByRole?: RelaysByRole;
}

function renderDialog(options: DialogOptions = {}) {
  const close = vi.fn();
  const dialogRef = { close, disableClose: false };
  const applyRuleTemplate = vi.fn(() => options.apply ?? of(APPLIED));
  TestBed.configureTestingModule({
    imports: [ApplyTemplateDialog],
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      {
        provide: ApiService,
        useValue: {
          applyRuleTemplate,
          fetchRuleTemplates: () => options.templates ?? of(RULE_TEMPLATES),
        },
      },
      { provide: MatDialogRef, useValue: dialogRef },
      {
        provide: MAT_DIALOG_DATA,
        useValue: {
          zone: options.zone ?? GREENHOUSE,
          relaysByRole: signal(options.relaysByRole ?? new Map()),
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(ApplyTemplateDialog);
  fixture.detectChanges();
  const dialog = fixture.nativeElement as HTMLElement;
  return {
    dialog,
    dialogRef,
    close,
    applyRuleTemplate,
    choose(templateName: string) {
      const option = [...dialog.querySelectorAll('mat-radio-button')].find(
        (radio) => radio.textContent?.includes(templateName),
      );
      const input = option?.querySelector('input');
      if (!input) throw new Error(`No ${templateName} option`);
      input.click();
      fixture.detectChanges();
    },
    apply(templateName: string) {
      findButton(dialog, `Apply ${templateName}`).click();
      fixture.detectChanges();
    },
    findApply: () =>
      [...dialog.querySelectorAll('button')].find((button) =>
        button.textContent?.trim().startsWith('Apply'),
      ),
  };
}

describe('ApplyTemplateDialog', () => {
  it('offers both reviewed templates and applies nothing until one is chosen', () => {
    const { dialog, findApply, applyRuleTemplate } = renderDialog();

    expect(dialog.textContent).toContain('Frost protection');
    expect(dialog.textContent).toContain('Greenhouse CO₂');
    expect(findApply()?.disabled).toBe(true);
    findApply()?.click();
    expect(applyRuleTemplate).not.toHaveBeenCalled();
  });

  it('shows every role of the chosen template with its setpoints and what it does when stale', () => {
    const { dialog, choose } = renderDialog();

    choose('Frost protection');

    const preview = dialog.querySelector('[aria-label="What it sets"]');
    expect(preview?.textContent).toContain('Heater');
    expect(preview?.textContent).toContain('On below 2 °C, off above 5 °C.');
    expect(preview?.textContent).toContain('Heat tape');
    expect(preview?.textContent).toContain('On below 4 °C, off above 6 °C.');
    expect(preview?.textContent).toContain('If its sensors go quiet: turn ON.');
    expect(preview?.textContent).toContain(
      "Keeps the zone's timezone, America/Edmonton.",
    );
  });

  it('names the roles the template stops driving', () => {
    const { dialog, choose } = renderDialog();

    choose('Frost protection');

    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(
      'No longer driven by tempestas: Lights.',
    );
  });

  it('says what happens to each relay the template stops driving', () => {
    const { dialog, choose } = renderDialog({
      relaysByRole: new Map([
        [
          DeviceRole.Lights,
          [
            buildRelay('Grow lights', true),
            buildRelay('Bench lights', false),
            buildRelay('Spare lights', true, true),
          ],
        ],
      ]),
    });

    choose('Frost protection');

    const lines = [...dialog.querySelectorAll('[role="alert"] li')].map(
      (line) => line.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(lines).toEqual([
      'Grow lights (Lights), ON now, will be switched off',
      'Bench lights (Lights), off now, stays off',
      'Spare lights (Lights), ON now, is held by hand, so it stays ON',
    ]);
    expect(
      dialog.querySelector('[role="alert"] a[href="/devices"]')?.textContent,
    ).toContain('Devices page');
  });

  it('warns that a dropped burner takes the zone’s night heat away', () => {
    const { dialog, choose } = renderDialog({
      zone: DRIVES_THE_BURNER,
      relaysByRole: new Map([
        [DeviceRole.Co2Generator, [buildRelay('CO2 burner', true)]],
      ]),
    });

    choose('Frost protection');

    const warning = dialog.querySelector('[role="alert"]')?.textContent;
    expect(warning).toContain("also this zone's heat at night");
    expect(warning).not.toContain('Heat is left ON');
  });

  it('says heat ends on, and that no rule watches it afterwards', () => {
    const { dialog, choose } = renderDialog({
      zone: PUMPHOUSE,
      relaysByRole: new Map([
        [DeviceRole.Heater, [buildRelay('Heater', false)]],
        [DeviceRole.HeatTape, [buildRelay('Heat tape', true)]],
      ]),
    });

    choose('Greenhouse CO₂');

    const warning = dialog.querySelector('[role="alert"]')?.textContent;
    expect(warning).toContain('will be switched ON');
    expect(warning).toContain('stays ON');
    expect(warning).toContain('runs until somebody changes it');
    expect(warning).not.toContain('heat at night');
  });

  it('says so when a role the template stops driving has no relay', () => {
    const { dialog, choose } = renderDialog({
      relaysByRole: new Map([[DeviceRole.Lights, []]]),
    });

    choose('Frost protection');

    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(
      'Lights has no relay in this zone',
    );
  });

  it('says the relay state is unknown, not that there is no relay, when the zone page cannot read its relays', () => {
    const { dialog, choose } = renderDialog({ relaysByRole: new Map() });

    choose('Frost protection');

    const warning = dialog.querySelector('[role="alert"]')?.textContent ?? '';
    expect(warning).toContain(
      'Lights: relay state unknown here; what the rules drive will be switched off',
    );
    expect(warning).not.toContain('has no relay');
  });

  it('warns of nothing when the template drives what the zone drives now', () => {
    const { dialog, choose } = renderDialog({ zone: PUMPHOUSE });

    choose('Frost protection');

    expect(dialog.querySelector('[role="alert"]')).toBeNull();
  });

  it('applies the chosen template to this zone only on confirm, then closes with it', () => {
    const { choose, findApply, applyRuleTemplate, close } = renderDialog();

    choose('Greenhouse CO₂');
    expect(applyRuleTemplate).not.toHaveBeenCalled();
    expect(findApply()?.textContent?.trim()).toBe('Apply Greenhouse CO₂');
    findApply()?.click();

    expect(applyRuleTemplate).toHaveBeenCalledExactlyOnceWith('z-green', {
      template: 'greenhouse-co2',
    });
    expect(close).toHaveBeenCalledWith(APPLIED);
  });

  it('stays open and lets the person try again when the server refuses', () => {
    const { choose, findApply, close } = renderDialog({
      apply: throwError(() => ({
        error: { code: ApiErrorCode.ControllerIsFollower },
      })),
    });

    choose('Frost protection');
    findApply()?.click();

    expect(close).not.toHaveBeenCalled();
    expect(findApply()?.disabled).toBe(false);
  });

  it('stays open to name what it switched off, and closes with it only when told to', () => {
    const applied = buildApplied([BURNER_SWITCHED_OFF]);
    const { dialog, dialogRef, choose, apply, close } = renderDialog({
      zone: DRIVES_THE_BURNER,
      apply: of(applied),
    });

    choose('Frost protection');
    apply('Frost protection');

    expect(dialog.querySelector('[role="status"]')?.textContent).toContain(
      'CO2 burner (CO₂ generator): switched off.',
    );
    expect(dialog.textContent).not.toContain('not confirmed off');
    expect(dialogRef.disableClose).toBe(true);
    expect(close).not.toHaveBeenCalled();

    findButton(dialog, 'Close').click();
    expect(close).toHaveBeenCalledWith(applied);
  });

  it('never calls a burner off that is not confirmed off, and says to check it', () => {
    const { dialog, choose, apply } = renderDialog({
      zone: DRIVES_THE_BURNER,
      apply: of(
        buildApplied([
          {
            ...BURNER_SWITCHED_OFF,
            outcome: 'not-confirmed-off',
            reason: 'Node "sim-pi" is offline',
          },
        ]),
      ),
    });

    choose('Frost protection');
    apply('Frost protection');

    const outcome = dialog.querySelector('[role="status"]')?.textContent;
    expect(outcome).toContain('NOT confirmed off');
    expect(outcome).toContain('nothing tries again. Node "sim-pi" is offline.');
    expect(outcome).toContain('Go and check');
    expect(outcome).toMatch(
      /names it only while it is on\s+or its agent is offline/,
    );
    expect(outcome).not.toContain('switched off');
  });

  it('says heat it switched on runs until somebody changes it', () => {
    const { dialog, choose, apply } = renderDialog({
      zone: PUMPHOUSE,
      apply: of(
        buildApplied([
          {
            deviceId: 'heater',
            deviceName: 'Pumphouse heater',
            role: DeviceRole.Heater,
            outcome: 'switched-on',
            reason: null,
          },
        ]),
      ),
    });

    choose('Greenhouse CO₂');
    apply('Greenhouse CO₂');

    expect(dialog.querySelector('[role="status"]')?.textContent).toContain(
      'Pumphouse heater (Heater): switched ON. It runs until somebody changes it',
    );
  });

  it('names the heat that kept a template from being applied, and lets the person try again', () => {
    const { dialog, dialogRef, choose, apply, findApply, close } = renderDialog(
      {
        zone: PUMPHOUSE,
        apply: throwError(() => ({
          error: {
            code: ApiErrorCode.HeatNotConfirmedOn,
            details: {
              devices: [
                {
                  deviceId: 'heater',
                  deviceName: 'Pumphouse heater',
                  role: DeviceRole.Heater,
                  reason: 'Pumphouse heater is within its minimum-off time',
                  canTurnOnAt: '2026-12-27T20:19:30.000Z',
                },
              ],
              switchedOn: ['Pumphouse heat tape'],
            },
          },
        })),
      },
    );

    choose('Greenhouse CO₂');
    apply('Greenhouse CO₂');

    const refusal = dialog.querySelector(
      '[aria-label="Why it was not applied"]',
    )?.textContent;
    expect(refusal).toContain('Not applied.');
    expect(refusal).toContain('within its minimum-off time');
    expect(refusal).toMatch(/It can come on from \d\d:19:30/);
    expect(refusal).toContain('The zone keeps its rules');
    expect(refusal?.replace(/\s+/g, ' ')).toContain(
      "driven by the zone's rules again: Pumphouse heat tape.",
    );
    expect(close).not.toHaveBeenCalled();
    expect(dialogRef.disableClose).toBe(false);
    expect(findApply()?.disabled).toBe(false);

    choose('Frost protection');
    expect(dialog.textContent).not.toContain('Not applied.');
  });

  it.each([
    ['the phone lost its connection', new ProgressEvent('error')],
    [
      'the hub lost the site',
      { code: ApiErrorCode.SiteUnreachable, message: 'no answer' },
    ],
    [
      'the server failed part way',
      { statusCode: 500, message: 'Internal server error' },
    ],
  ])(
    'says the template may have been applied, and where to look, when %s',
    (_description, errorBody) => {
      const { dialog, dialogRef, choose, apply, findApply } = renderDialog({
        zone: DRIVES_THE_BURNER,
        apply: throwError(() => ({ error: errorBody })),
      });

      choose('Frost protection');
      apply('Frost protection');

      const notice = dialog.querySelector('[aria-label="No answer came back"]');
      expect(notice?.textContent).toContain('may have been applied');
      expect(notice?.textContent).toContain("read the zone's card");
      expect(dialog.textContent).not.toContain('will be switched off');
      expect(findApply()).toBeUndefined();
      expect(dialogRef.disableClose).toBe(false);
      expect(findButton(dialog, 'Close').disabled).toBe(false);
    },
  );

  it('cannot be dismissed while it applies, so what was not confirmed is never missed', () => {
    const { dialog, dialogRef, choose, apply } = renderDialog({ apply: NEVER });

    choose('Frost protection');
    apply('Frost protection');

    expect(dialogRef.disableClose).toBe(true);
    expect(findButton(dialog, 'Cancel').disabled).toBe(true);
  });

  it('says so when the templates cannot be loaded, and applies nothing', () => {
    const { dialog, findApply } = renderDialog({
      templates: throwError(() => new Error('offline')),
    });

    expect(dialog.textContent).toContain('Could not load the templates.');
    expect(findApply()?.disabled).toBe(true);
  });

  it('closes on Cancel without applying anything', () => {
    const { dialog, applyRuleTemplate, choose } = renderDialog();
    choose('Frost protection');

    findButton(dialog, 'Cancel').click();

    expect(applyRuleTemplate).not.toHaveBeenCalled();
  });
});
