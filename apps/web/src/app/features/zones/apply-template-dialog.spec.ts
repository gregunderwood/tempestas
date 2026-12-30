import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { of, throwError, type Observable } from 'rxjs';
import {
  DeviceRole,
  type AppliedRuleTemplate,
  type RuleTemplate,
  type Zone,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { findButton } from '../../testing/find-button';
import {
  ApplyTemplateDialog,
  type RelaysByRole,
} from './apply-template-dialog';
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

const APPLIED = { zone: GREENHOUSE } as AppliedRuleTemplate;

function buildRelay(name: string, isOn: boolean): DeviceLine {
  return {
    id: `relay-${name}`,
    name,
    nodeId: 'node-elantris',
    where: 'elantris · BCM 17',
    isOn,
    isManual: false,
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
      { provide: MatDialogRef, useValue: { close } },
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

  it('says whether each relay the template stops driving is on now, and where to switch it off', () => {
    const { dialog, choose } = renderDialog({
      relaysByRole: new Map([
        [
          DeviceRole.Lights,
          [buildRelay('Grow lights', true), buildRelay('Bench lights', false)],
        ],
      ]),
    });

    choose('Frost protection');

    const warning = dialog.querySelector('[role="alert"]');
    expect(warning?.textContent).toContain('Grow lights (Lights) is ON now');
    expect(warning?.textContent).toContain('Bench lights (Lights) is off now');
    expect(warning?.querySelector('a[href="/devices"]')?.textContent).toContain(
      'Devices page',
    );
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
      'Lights: relay state unknown, check the Devices page',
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
      apply: throwError(() => new Error('follower')),
    });

    choose('Frost protection');
    findApply()?.click();

    expect(close).not.toHaveBeenCalled();
    expect(findApply()?.disabled).toBe(false);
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
