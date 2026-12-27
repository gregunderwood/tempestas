import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  type Signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatRadioModule } from '@angular/material/radio';
import { RouterLink } from '@angular/router';
import type {
  AppliedRuleTemplate,
  DeviceRole,
  RuleTemplate,
  RuleTemplateId,
  Zone,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { RelayStatePipe } from '../../shared/relay-state';
import { buildTemplatePreview } from './rule-template-words';
import type { DeviceLine } from './zone-view';

// A role missing from the map has no rule row to read, so its relays are unknown, not absent.
export type RelaysByRole = ReadonlyMap<DeviceRole, readonly DeviceLine[]>;

export interface ApplyTemplateDialogData {
  zone: Zone;
  relaysByRole: Signal<RelaysByRole>;
}

export const APPLY_TEMPLATE_DIALOG_SIZE = {
  width: '38rem',
  maxWidth: 'calc(100vw - 32px)',
};

type TemplatesState = 'loading' | 'loaded' | 'failed';

// The server starts a zone with no readable timezone on its own, as it does a new zone.
function describeZoneTimezone(zone: Zone): string {
  const timezone = zone.rulesConfig?.timezone;
  return typeof timezone === 'string' && timezone !== ''
    ? timezone
    : "the server's own";
}

@Component({
  selector: 'temp-apply-template-dialog',
  imports: [
    MatDialogModule,
    MatButtonModule,
    MatRadioModule,
    RouterLink,
    RelayStatePipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>Apply a template to {{ zone.displayName }}</h2>
    <mat-dialog-content>
      <p class="temp-muted">
        A template replaces this zone's rules with reviewed ones. Nothing
        changes until you confirm.
      </p>

      @if (templatesState() === 'loading') {
        <p class="temp-muted">Loading the templates…</p>
      } @else if (templatesState() === 'failed') {
        <p class="temp-problem" role="alert">Could not load the templates.</p>
      } @else {
        <mat-radio-group
          class="choices"
          aria-label="Template"
          [value]="chosenId()"
          (change)="choose($event.value)"
        >
          @for (template of templates(); track template.id) {
            <mat-radio-button [value]="template.id">
              <span class="choice__name">{{ template.displayName }}</span>
              <span class="choice__summary">{{ template.summary }}</span>
            </mat-radio-button>
          }
        </mat-radio-group>
      }

      @if (preview(); as shown) {
        <section class="preview" aria-label="What it sets">
          <p>{{ shown.sensorPolicy }}</p>
          @if (shown.daylight) {
            <p>{{ shown.daylight }}</p>
          }
          <ul class="roles">
            @for (line of shown.roles; track line.role) {
              <li class="role">
                <strong>{{ line.label }}</strong>
                <span>{{ line.setpoints }}</span>
                <span class="role__stale">{{ line.whenStale }}</span>
              </li>
            }
          </ul>
          @if (rolesTurnedOff().length > 0) {
            <div class="temp-problem" role="alert">
              <p>
                No longer driven by tempestas: {{ rolesTurnedOffNames() }}.
                Their relays stay as they are when you confirm, with no rule and
                nothing watching their sensors.
              </p>
              <ul class="dropped" aria-label="Relays left as they are">
                @for (dropped of rolesTurnedOff(); track dropped.role) {
                  @if (dropped.relays; as relays) {
                    @for (relay of relays; track relay.id) {
                      <li [class.dropped--on]="relay.isOn">
                        {{ relay.name }} ({{ dropped.label }}) is
                        <strong>{{ relay.isOn | relayState }}</strong> now
                      </li>
                    } @empty {
                      <li>{{ dropped.label }} has no relay in this zone</li>
                    }
                  } @else {
                    <li class="dropped--unknown">
                      {{ dropped.label }}: relay state unknown, check the
                      Devices page
                    </li>
                  }
                }
              </ul>
              <p>
                Switch one off on the
                <a routerLink="/devices">Devices page</a>, before or after you
                apply.
              </p>
            </div>
          }
          <p class="temp-muted">
            Keeps the zone's timezone, {{ shown.timezone }}.
          </p>
        </section>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" mat-dialog-close>Cancel</button>
      <button
        mat-flat-button
        type="button"
        [disabled]="!chosen() || isSaving()"
        (click)="confirm()"
      >
        {{ confirmLabel() }}
      </button>
    </mat-dialog-actions>
  `,
  styles: `
    mat-dialog-content {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }
    .choices {
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
    }
    .choice__name {
      display: block;
      font-weight: 600;
    }
    .choice__summary {
      display: block;
      font-size: 0.85rem;
      opacity: 0.8;
    }
    .preview {
      padding: 0.5rem 0.75rem;
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: 8px;
    }
    .preview p {
      margin: 0 0 0.5rem;
    }
    .roles {
      list-style: none;
      margin: 0 0 0.5rem;
      padding: 0;
      display: grid;
      gap: 0.5rem;
    }
    .role {
      display: flex;
      flex-direction: column;
    }
    .role__stale {
      font-size: 0.85rem;
      opacity: 0.8;
    }
    .temp-muted {
      opacity: 0.7;
    }
    .dropped {
      margin: 0 0 0.5rem;
      padding-left: 1.25rem;
    }
    .dropped--on strong,
    .dropped--unknown {
      color: var(--mat-sys-error);
    }
    .temp-problem {
      margin: 0 0 0.5rem;
      padding: 0.5rem 0.75rem;
      border-left: 4px solid var(--mat-sys-error);
    }
  `,
})
export class ApplyTemplateDialog {
  private readonly api = inject(ApiService);
  private readonly dialogRef = inject(
    MatDialogRef<ApplyTemplateDialog, AppliedRuleTemplate>,
  );
  private readonly data = inject<ApplyTemplateDialogData>(MAT_DIALOG_DATA);
  protected readonly zone = this.data.zone;

  protected readonly templates = signal<RuleTemplate[]>([]);
  protected readonly templatesState = signal<TemplatesState>('loading');
  protected readonly chosenId = signal<RuleTemplateId | null>(null);
  protected readonly isSaving = signal(false);

  protected readonly chosen = computed(
    () =>
      this.templates().find((template) => template.id === this.chosenId()) ??
      null,
  );

  protected readonly preview = computed(() => {
    const template = this.chosen();
    if (!template) return null;
    return buildTemplatePreview(
      template,
      this.zone.rulesConfig,
      describeZoneTimezone(this.zone),
    );
  });

  protected readonly rolesTurnedOff = computed(() => {
    const relaysByRole = this.data.relaysByRole();
    return (this.preview()?.rolesTurnedOff ?? []).map((dropped) => ({
      ...dropped,
      relays: relaysByRole.get(dropped.role),
    }));
  });

  protected readonly rolesTurnedOffNames = computed(() =>
    this.rolesTurnedOff()
      .map((dropped) => dropped.label)
      .join(', '),
  );

  protected readonly confirmLabel = computed(() => {
    const template = this.chosen();
    return template ? `Apply ${template.displayName}` : 'Apply';
  });

  constructor() {
    this.loadTemplates();
  }

  protected choose(templateId: RuleTemplateId): void {
    this.chosenId.set(templateId);
  }

  confirm(): void {
    const template = this.chosen();
    if (!template || this.isSaving()) return;
    this.isSaving.set(true);
    this.api
      .applyRuleTemplate(this.zone.id, { template: template.id })
      .subscribe({
        next: (applied) => this.dialogRef.close(applied),
        error: () => this.isSaving.set(false),
      });
  }

  private loadTemplates(): void {
    this.api
      .fetchRuleTemplates()
      .pipe(takeUntilDestroyed())
      .subscribe({
        next: (templates) => {
          this.templates.set(templates);
          this.templatesState.set('loaded');
        },
        error: () => this.templatesState.set('failed'),
      });
  }
}
