import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  type OnInit,
} from '@angular/core';
import { MatCardModule } from '@angular/material/card';
import { Router } from '@angular/router';
import {
  HUB_PAGE_PATHS,
  SIGN_IN_REFUSAL_QUERY,
  type SiteRefusal,
} from '@tempestas/domain';
import { BrowserLocation } from '../../core/browser-location';
import { HubSitesService } from '../../core/hub-sites.service';

const REFUSED_TICKET: SiteRefusal = 'site-link';

/** Where a site's dashboard sends someone switching to another of their sites: a fresh ticket, then that site. */
@Component({
  selector: 'hub-open-site-page',
  imports: [MatCardModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mat-card appearance="outlined" class="panel">
      <mat-card-header>
        <mat-card-title>Opening {{ slug() }}…</mat-card-title>
      </mat-card-header>
    </mat-card>
  `,
  styleUrl: '../panel.scss',
})
export class OpenSitePage implements OnInit {
  private readonly sitesService = inject(HubSitesService);
  private readonly router = inject(Router);
  private readonly location = inject(BrowserLocation);
  /** Bound from the route's `:slug`. */
  readonly slug = input.required<string>();

  // Replaced rather than kept in history, so Back from the site returns to the dashboard the person came from.
  async ngOnInit(): Promise<void> {
    try {
      const { enterUrl } = await this.sitesService.requestTicket(this.slug());
      this.location.replace(enterUrl);
    } catch {
      await this.router.navigate([HUB_PAGE_PATHS.refused], {
        queryParams: { [SIGN_IN_REFUSAL_QUERY]: REFUSED_TICKET },
        replaceUrl: true,
      });
    }
  }
}
