import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatTabsModule } from '@angular/material/tabs';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { openBrowserStorage } from '../../shared/arrange/card-order';
import { writeLastReportPath } from './last-report';
import { REPORT_TABS } from './report-tabs';

@Component({
  selector: 'temp-reports-page',
  imports: [MatTabsModule, RouterLink, RouterLinkActive, RouterOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav
      mat-tab-nav-bar
      class="temp-report-tabs"
      aria-label="Reports"
      [tabPanel]="reportPanel"
    >
      @for (tab of reportTabs; track tab.path) {
        <a
          mat-tab-link
          [routerLink]="tab.path"
          routerLinkActive
          #activeLink="routerLinkActive"
          [active]="activeLink.isActive"
          (isActiveChange)="rememberWhenShown(tab.path, $event)"
          >{{ tab.label }}</a
        >
      }
    </nav>
    <mat-tab-nav-panel #reportPanel>
      <router-outlet />
    </mat-tab-nav-panel>
  `,
  styles: `
    .temp-report-tabs {
      margin-bottom: 1rem;
    }
  `,
})
export class ReportsPage {
  private readonly browserStorage = openBrowserStorage();

  protected readonly reportTabs = REPORT_TABS;

  protected rememberWhenShown(path: string, isShown: boolean): void {
    if (isShown) writeLastReportPath(this.browserStorage, path);
  }
}
