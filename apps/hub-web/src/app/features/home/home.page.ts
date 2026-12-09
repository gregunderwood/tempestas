import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatChipsModule } from '@angular/material/chips';
import { Router } from '@angular/router';
import { HUB_PAGE_PATHS } from '@tempestas/domain';
import { HubAuthService } from '../../core/hub-auth.service';

@Component({
  selector: 'hub-home-page',
  imports: [MatButtonModule, MatCardModule, MatChipsModule],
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
            <p class="detail">
              Your sites will be listed here once you add them.
            </p>
          } @else {
            <p class="detail">
              Your sites will be listed here once the owner shares them.
            </p>
          }
        </mat-card-content>
        <mat-card-actions>
          <button mat-stroked-button type="button" (click)="signOut()">
            Sign out
          </button>
        </mat-card-actions>
      </mat-card>
    }
  `,
  styleUrl: '../panel.scss',
})
export class HomePage {
  private readonly auth = inject(HubAuthService);
  private readonly router = inject(Router);

  protected readonly person = this.auth.person;
  protected readonly greetingName = computed(
    () => this.person()?.displayName ?? this.person()?.email ?? '',
  );

  protected async signOut(): Promise<void> {
    await this.auth.signOut();
    await this.router.navigateByUrl(HUB_PAGE_PATHS.signIn);
  }
}
