import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { BrowserLocation } from '../../core/browser-location';
import { SIGN_IN_ADDRESS } from '../../core/hub-auth.service';

@Component({
  selector: 'hub-sign-in-page',
  imports: [MatButtonModule, MatCardModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mat-card appearance="outlined" class="panel">
      <mat-card-header>
        <mat-card-title>Sign in</mat-card-title>
        <mat-card-subtitle
          >The hub is open to people the owner has invited.</mat-card-subtitle
        >
      </mat-card-header>
      <mat-card-content>
        @if (hasSignInFailed()) {
          <p class="problem" role="alert">
            That sign-in could not be checked, so it was not used. Please try
            again.
          </p>
        }
      </mat-card-content>
      <mat-card-actions>
        <button mat-flat-button type="button" (click)="signInWithGoogle()">
          Sign in with Google
        </button>
      </mat-card-actions>
    </mat-card>
  `,
  styleUrl: '../panel.scss',
})
export class SignInPage {
  private readonly location = inject(BrowserLocation);

  /** Bound from the query string when the hub could not trust the provider's reply. */
  readonly failed = input<string | undefined>();
  protected readonly hasSignInFailed = computed(
    () => this.failed() !== undefined,
  );

  protected signInWithGoogle(): void {
    this.location.assign(SIGN_IN_ADDRESS);
  }
}
