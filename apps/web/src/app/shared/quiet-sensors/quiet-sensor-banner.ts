import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  signal,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import type { SystemStatus } from '@tempestas/domain';
import { openBrowserStorage } from '../arrange/card-order';
import { summarizeQuietSensors } from './quiet-sensor-summary';

export const HIDDEN_BANNER_STORAGE_KEY = 'tempestas.quiet-sensor-banner.hidden';

// Hiding collapses rather than removes: holding last state is only safe while the alarm is visible.
@Component({
  selector: 'temp-quiet-sensor-banner',
  imports: [DatePipe, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (summary(); as shown) {
      @if (isCollapsed()) {
        <div class="banner banner--collapsed" role="alert">
          <span class="banner__mark" aria-hidden="true">&#9888;</span>
          <span class="banner__headline">{{ shown.headline }}</span>
          <button
            type="button"
            class="banner__toggle"
            aria-expanded="false"
            (click)="show()"
          >
            Show
          </button>
        </div>
      } @else {
        <div class="banner" role="alert">
          <span class="banner__mark" aria-hidden="true">&#9888;</span>
          <div class="banner__body">
            <strong>Sensors have gone quiet.</strong>
            @for (zone of shown.staleZones; track zone.zoneSlug) {
              <p class="banner__zone">
                {{ zone.zoneName }} has no fresh readings, so:
                {{ zone.actions.join(', ') }}.
              </p>
            } @empty {
              @if (isLeading()) {
                <p>The rules still have other sensors to go on.</p>
              }
            }
            @if (shown.quietSensors.length > 0) {
              <p>Not reporting:</p>
              <ul class="banner__sensors">
                @for (sensor of shown.quietSensors; track sensor.key) {
                  <li>
                    <a [routerLink]="['/nodes', sensor.nodeId]">{{
                      sensor.key
                    }}</a>
                    since {{ sensor.lastReadingAt | date: 'HH:mm' }} ({{
                      sensor.quietFor
                    }})
                  </li>
                }
              </ul>
            }
          </div>
          <button
            type="button"
            class="banner__toggle"
            aria-expanded="true"
            (click)="hide(shown.signature)"
          >
            Hide
          </button>
        </div>
      }
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .banner {
      display: flex;
      align-items: flex-start;
      gap: 0.75rem;
      padding: 1rem 1.5rem;
      background: var(--mat-sys-error-container);
      color: var(--mat-sys-on-error-container);
      border-bottom: 4px solid var(--mat-sys-error);
      font-size: 1rem;
      line-height: 1.4;
    }
    .banner--collapsed {
      align-items: center;
      padding: 0.4rem 1.5rem;
      font-size: 0.9rem;
    }
    .banner__mark {
      font-size: 1.6rem;
      line-height: 1;
      flex: 0 0 auto;
    }
    .banner--collapsed .banner__mark {
      font-size: 1.1rem;
    }
    .banner__body,
    .banner__headline {
      flex: 1 1 auto;
      min-width: 0;
    }
    .banner__body p {
      margin: 0.25rem 0 0;
    }
    .banner__sensors {
      margin: 0.15rem 0 0;
      padding-left: 1.25rem;
    }
    .banner a {
      color: inherit;
      font-weight: 600;
    }
    .banner__toggle {
      flex: 0 0 auto;
      font: inherit;
      font-weight: 600;
      color: inherit;
      background: none;
      border: 1px solid currentColor;
      border-radius: 1rem;
      padding: 0.2rem 0.9rem;
      cursor: pointer;
    }
  `,
})
export class QuietSensorBanner {
  readonly status = input.required<SystemStatus | null>();

  private readonly storage = openBrowserStorage();
  private readonly hiddenSignature = signal(
    this.storage?.getItem(HIDDEN_BANNER_STORAGE_KEY) ?? null,
  );

  protected readonly summary = computed(() =>
    summarizeQuietSensors(this.status()),
  );
  protected readonly isLeading = computed(
    () => this.status()?.isLeading === true,
  );
  protected readonly isCollapsed = computed(
    () => this.summary()?.signature === this.hiddenSignature(),
  );

  protected hide(signature: string): void {
    this.hiddenSignature.set(signature);
    this.storage?.setItem(HIDDEN_BANNER_STORAGE_KEY, signature);
  }

  protected show(): void {
    this.hiddenSignature.set(null);
    this.storage?.removeItem(HIDDEN_BANNER_STORAGE_KEY);
  }
}
