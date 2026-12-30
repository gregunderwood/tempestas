import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  type Signal,
} from '@angular/core';
import type { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatRadioModule } from '@angular/material/radio';
import type {
  AppliedRuleTemplate,
  HeatNotConfirmedOnDetails,
  RuleTemplate,
  RuleTemplateId,
  Zone,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { AnswerLost } from './answer-lost';
import {
  buildDroppedDevicesView,
  isRefusal,
  readHeatNotConfirmedOn,
  type RelaysByRole,
} from './dropped-device-words';
import { DroppedDevicesOutcome } from './dropped-devices-outcome';
import { DroppedDevicesPreview } from './dropped-devices-preview';
import { HeatNotConfirmed } from './heat-not-confirmed';
import { buildTemplatePreview } from './rule-template-words';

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
    DroppedDevicesPreview,
    DroppedDevicesOutcome,
    HeatNotConfirmed,
    AnswerLost,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>Apply a template to {{ zone.displayName }}</h2>
    <mat-dialog-content>
      @if (applied(); as result) {
        <temp-dropped-devices-outcome [devices]="result.droppedDevices" />
      } @else if (isAnswerLost()) {
        <temp-answer-lost />
      } @else {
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
            @if (dropped(); as droppedDevices) {
              <temp-dropped-devices-preview [dropped]="droppedDevices" />
            }
            <p class="temp-muted">
              Keeps the zone's timezone, {{ shown.timezone }}.
            </p>
          </section>
        }
        @if (heatNotConfirmed(); as heat) {
          <temp-heat-not-confirmed [heat]="heat" />
        }
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      @if (applied(); as result) {
        <button mat-flat-button type="button" (click)="close(result)">
          Close
        </button>
      } @else if (isAnswerLost()) {
        <button mat-flat-button type="button" mat-dialog-close>Close</button>
      } @else {
        <button
          mat-button
          type="button"
          mat-dialog-close
          [disabled]="isSaving()"
        >
          Cancel
        </button>
        <button
          mat-flat-button
          type="button"
          [disabled]="!chosen() || isSaving()"
          (click)="confirm()"
        >
          {{ confirmLabel() }}
        </button>
      }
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
  /** Set once applied with devices dropped, so the person reads what happened to each. */
  protected readonly applied = signal<AppliedRuleTemplate | null>(null);
  protected readonly heatNotConfirmed =
    signal<HeatNotConfirmedOnDetails | null>(null);
  protected readonly isAnswerLost = signal(false);

  protected readonly chosen = computed(
    () =>
      this.templates().find((template) => template.id === this.chosenId()) ??
      null,
  );

  protected readonly preview = computed(() => {
    const template = this.chosen();
    if (!template) return null;
    return buildTemplatePreview(template, describeZoneTimezone(this.zone));
  });

  protected readonly dropped = computed(() => {
    const template = this.chosen();
    if (!template) return null;
    const view = buildDroppedDevicesView(
      this.zone.rulesConfig,
      template,
      this.data.relaysByRole(),
    );
    return view.roles.length > 0 ? view : null;
  });

  protected readonly confirmLabel = computed(() => {
    const template = this.chosen();
    return template ? `Apply ${template.displayName}` : 'Apply';
  });

  constructor() {
    this.loadTemplates();
  }

  protected choose(templateId: RuleTemplateId): void {
    this.chosenId.set(templateId);
    this.heatNotConfirmed.set(null);
  }

  confirm(): void {
    const template = this.chosen();
    if (!template || this.isSaving()) return;
    this.heatNotConfirmed.set(null);
    this.setSaving(true);
    this.api
      .applyRuleTemplate(this.zone.id, { template: template.id })
      .subscribe({
        next: (applied) => this.finish(applied),
        error: (error: HttpErrorResponse) => {
          this.setSaving(false);
          this.isAnswerLost.set(!isRefusal(error.error));
          this.heatNotConfirmed.set(readHeatNotConfirmedOn(error.error));
        },
      });
  }

  protected close(applied: AppliedRuleTemplate): void {
    this.dialogRef.close(applied);
  }

  private finish(applied: AppliedRuleTemplate): void {
    if (applied.droppedDevices.length === 0) {
      this.close(applied);
      return;
    }
    this.applied.set(applied);
  }

  // Dismissed while it applies, the dialog could not say what was not confirmed off.
  private setSaving(isSaving: boolean): void {
    this.isSaving.set(isSaving);
    this.dialogRef.disableClose = isSaving;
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
