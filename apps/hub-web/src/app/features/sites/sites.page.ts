import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  type OnInit,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatChipsModule } from '@angular/material/chips';
import { MatListModule } from '@angular/material/list';
import { Router, RouterLink } from '@angular/router';
import { HUB_PAGE_PATHS, type HubSite } from '@tempestas/domain';
import { HubAuthService } from '../../core/hub-auth.service';
import { describeProblem, HubSitesService } from '../../core/hub-sites.service';

@Component({
  selector: 'hub-sites-page',
  imports: [
    MatButtonModule,
    MatCardModule,
    MatChipsModule,
    MatListModule,
    RouterLink,
  ],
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
              <mat-list class="sites" aria-label="Sites">
                @for (site of visibleSites; track site.slug) {
                  <mat-list-item>
                    <span matListItemTitle>{{ site.displayName }}</span>
                    <span matListItemLine>{{ site.slug }}</span>
                  </mat-list-item>
                }
              </mat-list>
            }
          }
        </mat-card-content>
        <mat-card-actions class="actions">
          @if (signedIn.isOwner) {
            <a mat-flat-button [routerLink]="accessPath">Manage access</a>
          }
          <button mat-stroked-button type="button" (click)="signOut()">
            Sign out
          </button>
        </mat-card-actions>
      </mat-card>
    }
  `,
  styleUrl: '../panel.scss',
})
export class SitesPage implements OnInit {
  private readonly auth = inject(HubAuthService);
  private readonly sitesService = inject(HubSitesService);
  private readonly router = inject(Router);

  protected readonly accessPath = HUB_PAGE_PATHS.access;
  protected readonly person = this.auth.person;
  protected readonly sites = signal<HubSite[] | null>(null);
  protected readonly problem = signal<string | null>(null);
  protected readonly greetingName = computed(
    () => this.person()?.displayName ?? this.person()?.email ?? '',
  );

  async ngOnInit(): Promise<void> {
    try {
      this.sites.set(await this.sitesService.listSites());
    } catch (error) {
      this.problem.set(describeProblem(error));
    }
  }

  protected async signOut(): Promise<void> {
    await this.auth.signOut();
    await this.router.navigateByUrl(HUB_PAGE_PATHS.signIn);
  }
}
