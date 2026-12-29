import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

@Component({
  selector: 'hub-root',
  imports: [RouterOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="masthead">
      <span class="wordmark">tempestas</span>
      <span class="product">hub</span>
    </header>
    <main class="page">
      <router-outlet />
    </main>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-height: 100%;
    }
    .masthead {
      display: flex;
      align-items: baseline;
      gap: 6px;
      padding: 16px 24px;
      font: var(--mat-sys-title-large);
    }
    .wordmark {
      color: var(--mat-sys-primary);
    }
    .product {
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-title-medium);
    }
    .page {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      padding: 8vh 16px 32px;
    }
  `,
})
export class App {}
