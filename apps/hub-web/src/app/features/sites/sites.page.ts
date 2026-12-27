import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  HostListener,
  inject,
  type OnInit,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatChipsModule } from '@angular/material/chips';
import { Router, RouterLink } from '@angular/router';
import { HUB_PAGE_PATHS, type HubSite } from '@tempestas/domain';
import { BrowserLocation } from '../../core/browser-location';
import { HubAuthService } from '../../core/hub-auth.service';
import type { LiveFeedEvent } from '../../core/hub-live.service';
import { describeProblem, HubSitesService } from '../../core/hub-sites.service';
import { describeSiteStatus } from './site-status';

type FeedState = 'live' | 'interrupted' | 'ended';

const FEED_NOTICES: Record<Exclude<FeedState, 'live'>, string> = {
  interrupted:
    'This list is not updating while the hub cannot be reached. It shows what each site runs again once the connection returns.',
  ended:
    'This list stopped updating because your hub session ended. Sign in again to see what each site runs now.',
};

@Component({
  selector: 'hub-sites-page',
  imports: [MatButtonModule, MatCardModule, MatChipsModule, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (person(); as signedIn) {
      <mat-card appearance="outlined" class="panel">
        <mat-card-header>
          <mat-card-title>Signed in as {{ greetingName() }}</mat-card-title>
          <mat-card-subtitle>{{ signedIn.email }}</mat-card-subtitle>
        </mat-card-header>
        <mat-card-content>
          @if (signedIn.isOwner) {
            <mat-chip-set aria-label="Role"
              ><mat-chip>Owner</mat-chip></mat-chip-set
            >
          }
          <h2 class="section-title">
            {{ signedIn.isOwner ? 'Your sites' : 'Sites you can view' }}
          </h2>
          @if (problem(); as problemText) {
            <p class="problem" role="alert">{{ problemText }}</p>
          } @else if (sites(); as visibleSites) {
            @if (visibleSites.length === 0) {
              <p class="detail empty">
                {{
                  signedIn.isOwner
                    ? 'No sites are entered yet. Add one from the hub’s shell.'
                    : 'No sites have been shared with you yet. The owner can give you access to one.'
                }}
              </p>
            } @else {
              @if (feedNotice(); as notice) {
                <p class="problem" role="alert">{{ notice }}</p>
              }
              <ul class="sites" aria-label="Sites">
                @for (site of visibleSites; track site.slug) {
                  <li class="site">
                    <div class="site-text">
                      <span class="site-name">{{ site.displayName }}</span>
                      @if (isLive()) {
                        @let statusLine = describeSiteStatus(site.status);
                        <span [class]="'site-status tone-' + statusLine.tone">{{
                          statusLine.text
                        }}</span>
                      }
                      @if (site.hasViewerGrant) {
                        <span class="site-detail">{{ site.slug }}</span>
                      } @else {
                        <span class="site-detail"
                          >Not shared with you.
                          <a [routerLink]="accessPath">Give yourself viewer</a>
                          to open it.</span
                        >
                      }
                    </div>
                    @if (site.hasViewerGrant) {
                      <button
                        mat-flat-button
                        type="button"
                        [attr.aria-label]="'Open ' + site.displayName"
                        [disabled]="openingSlug() !== null"
                        (click)="open(site)"
                      >
                        Open
                      </button>
                    }
                  </li>
                }
              </ul>
            }
          }
        </mat-card-content>
        <mat-card-actions class="actions">
          @if (signedIn.isOwner) {
            <a mat-flat-button [routerLink]="accessPath">Manage access</a>
            <a mat-stroked-button [routerLink]="systemPath">System</a>
          }
          <button mat-stroked-button type="button" (click)="signOut()">
            Sign out
          </button>
        </mat-card-actions>
      </mat-card>
    }
  `,
  styleUrls: ['../panel.scss', './sites.page.scss'],
})
export class SitesPage implements OnInit {
  private readonly auth = inject(HubAuthService);
  private readonly sitesService = inject(HubSitesService);
  private readonly router = inject(Router);
  private readonly location = inject(BrowserLocation);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly accessPath = HUB_PAGE_PATHS.access;
  protected readonly systemPath = HUB_PAGE_PATHS.system;
  protected readonly person = this.auth.person;
  protected readonly sites = signal<HubSite[] | null>(null);
  protected readonly problem = signal<string | null>(null);
  protected readonly openingSlug = signal<string | null>(null);
  private readonly feedState = signal<FeedState>('live');
  protected readonly isLive = computed(() => this.feedState() === 'live');
  protected readonly feedNotice = computed(() => {
    const state = this.feedState();
    return state === 'live' ? null : FEED_NOTICES[state];
  });
  protected readonly greetingName = computed(
    () => this.person()?.displayName ?? this.person()?.email ?? '',
  );

  protected readonly describeSiteStatus = describeSiteStatus;

  async ngOnInit(): Promise<void> {
    try {
      this.sites.set(await this.sitesService.listSites());
    } catch (error) {
      this.problem.set(describeProblem(error));
      return;
    }
    this.followPushedSites();
  }

  private followPushedSites(): void {
    this.sitesService
      .watchSites()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (event) => this.follow(event),
        error: () => this.feedState.set('ended'),
      });
  }

  private follow(event: LiveFeedEvent<HubSite[]>): void {
    if (event.kind === 'interrupted') {
      this.feedState.set('interrupted');
      return;
    }
    this.sites.set(event.payload);
    this.feedState.set('live');
  }

  // Coming back from a site can restore this page from the back-forward cache, mid-open.
  @HostListener('window:pageshow')
  protected allowOpeningAgain(): void {
    this.openingSlug.set(null);
  }

  /** Only a viewer grant opens a site, the owner's included; the hub refuses a ticket to anyone else. */
  protected async open(site: HubSite): Promise<void> {
    this.openingSlug.set(site.slug);
    try {
      const { enterUrl } = await this.sitesService.requestTicket(site.slug);
      this.location.assign(enterUrl);
    } catch (error) {
      this.problem.set(describeProblem(error));
      this.openingSlug.set(null);
    }
  }

  protected async signOut(): Promise<void> {
    await this.auth.signOut();
    await this.router.navigateByUrl(HUB_PAGE_PATHS.signIn);
  }
}
