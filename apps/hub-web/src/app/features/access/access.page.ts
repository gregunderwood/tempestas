import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  inject,
  type OnInit,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatListModule } from '@angular/material/list';
import { MatSelectModule } from '@angular/material/select';
import { RouterLink } from '@angular/router';
import {
  HUB_PAGE_PATHS,
  type HubPerson,
  type HubSiteAccess,
  type HubSiteGrant,
} from '@tempestas/domain';
import { describeProblem, HubSitesService } from '../../core/hub-sites.service';

type ChosenEmailBySite = Record<string, string | undefined>;

@Component({
  selector: 'hub-access-page',
  imports: [
    DatePipe,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatListModule,
    MatSelectModule,
    RouterLink,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="page-header">
      <h1 class="page-title">Who may view each site</h1>
      <p class="detail">
        A viewer can look at a site and change nothing there. Every grant and
        revoke is recorded below with who made it and when.
      </p>
      <a mat-button [routerLink]="sitesPath">Back to sites</a>
    </header>
    @if (problem(); as problemText) {
      <p class="problem" role="alert">{{ problemText }}</p>
    }
    @for (entry of access(); track entry.site.slug) {
      <mat-card appearance="outlined" class="panel site">
        <mat-card-header>
          <mat-card-title>{{ entry.site.displayName }}</mat-card-title>
          <mat-card-subtitle
            >{{ entry.site.slug }} · leader at
            {{ entry.site.leaderAddress }}</mat-card-subtitle
          >
        </mat-card-header>
        <mat-card-content>
          <h2 class="section-title">Viewers</h2>
          @if (entry.grants.length === 0) {
            <p class="detail">Nobody has been given access yet.</p>
          } @else {
            <mat-list
              [attr.aria-label]="'Viewers of ' + entry.site.displayName"
            >
              @for (grant of entry.grants; track grant.personId) {
                <mat-list-item>
                  <span matListItemTitle>{{ grant.personEmail }}</span>
                  <span matListItemLine
                    >Viewer since {{ grant.grantedAt | date: 'medium' }}</span
                  >
                  <button
                    matListItemMeta
                    mat-button
                    type="button"
                    [attr.aria-label]="'Revoke ' + grant.personEmail"
                    (click)="revoke(entry, grant)"
                  >
                    Revoke
                  </button>
                </mat-list-item>
              }
            </mat-list>
          }
          @if (candidatesFor(entry); as candidates) {
            @if (candidates.length > 0) {
              <div class="grant">
                <mat-form-field appearance="outline" class="person">
                  <mat-label>Give viewer access to</mat-label>
                  <mat-select
                    [value]="chosenEmail()[entry.site.slug]"
                    (valueChange)="choose(entry, $event)"
                  >
                    @for (person of candidates; track person.id) {
                      <mat-option [value]="person.email">{{
                        person.displayName
                          ? person.displayName + ' · ' + person.email
                          : person.email
                      }}</mat-option>
                    }
                  </mat-select>
                </mat-form-field>
                <button
                  mat-flat-button
                  type="button"
                  [disabled]="!chosenEmail()[entry.site.slug]"
                  (click)="grantViewer(entry)"
                >
                  Give viewer access
                </button>
              </div>
            }
          }
          <h2 class="section-title">History</h2>
          @if (entry.history.length === 0) {
            <p class="detail">No changes yet.</p>
          } @else {
            <ol
              class="history"
              [attr.aria-label]="'History of ' + entry.site.displayName"
            >
              @for (event of entry.history; track event.id) {
                <li>
                  <span class="what"
                    >{{ event.actedByEmail ?? 'Someone since removed' }}
                    {{ event.action }} {{ event.role }}
                    {{ event.action === 'granted' ? 'to' : 'from' }}
                    {{ event.personEmail }}</span
                  >
                  <span class="when">{{ event.actedAt | date: 'medium' }}</span>
                </li>
              }
            </ol>
          }
        </mat-card-content>
      </mat-card>
    } @empty {
      @if (isLoaded()) {
        <p class="detail empty">
          No sites are entered yet. Add one from the hub’s shell.
        </p>
      }
    }
  `,
  styleUrl: './access.page.scss',
})
export class AccessPage implements OnInit {
  private readonly sitesService = inject(HubSitesService);

  protected readonly sitesPath = HUB_PAGE_PATHS.sites;
  protected readonly access = signal<HubSiteAccess[]>([]);
  protected readonly people = signal<HubPerson[]>([]);
  protected readonly isLoaded = signal(false);
  protected readonly problem = signal<string | null>(null);
  protected readonly chosenEmail = signal<ChosenEmailBySite>({});

  ngOnInit(): Promise<void> {
    return this.attempt(() => this.reload());
  }

  /** Invited people, not the owner, who hold no grant on this site yet. */
  protected candidatesFor(entry: HubSiteAccess): HubPerson[] {
    const granted = new Set(entry.grants.map((grant) => grant.personId));
    return this.people().filter(
      (person) => !person.isOwner && !granted.has(person.id),
    );
  }

  protected choose(entry: HubSiteAccess, email: string): void {
    this.chosenEmail.update((chosen) => ({
      ...chosen,
      [entry.site.slug]: email,
    }));
  }

  protected grantViewer(entry: HubSiteAccess): Promise<void> {
    const email = this.chosenEmail()[entry.site.slug];
    if (!email) {
      return Promise.resolve();
    }
    return this.attempt(async () => {
      await this.sitesService.grantViewer(entry.site.slug, email);
      this.choose(entry, '');
      await this.reload();
    });
  }

  protected revoke(entry: HubSiteAccess, grant: HubSiteGrant): Promise<void> {
    return this.attempt(async () => {
      await this.sitesService.revoke(entry.site.slug, grant.personId);
      await this.reload();
    });
  }

  private async reload(): Promise<void> {
    const [access, people] = await Promise.all([
      this.sitesService.listAccess(),
      this.sitesService.listPeople(),
    ]);
    this.access.set(access);
    this.people.set(people);
    this.isLoaded.set(true);
  }

  private async attempt(work: () => Promise<void>): Promise<void> {
    this.problem.set(null);
    try {
      await work();
    } catch (error) {
      this.problem.set(describeProblem(error));
    }
  }
}
