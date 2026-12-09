import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { BrowserLocation } from '../../core/browser-location';
import { SIGN_IN_ADDRESS } from '../../core/hub-auth.service';

@Component({
  selector: 'hub-refused-page',
  imports: [MatButtonModule, MatCardModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mat-card appearance="outlined" class="panel">
      <mat-card-header>
        <mat-card-title>This account isn't invited</mat-card-title>
      </mat-card-header>
      <mat-card-content>
        <p class="detail">
          The hub only lets in people its owner has invited, and the account you
          chose is not one of them. Nothing about it was kept.
        </p>
        <p class="detail">
          If you were invited under another address, sign in with that account
          instead.
        </p>
      </mat-card-content>
      <mat-card-actions>
        <button mat-stroked-button type="button" (click)="tryAnotherAccount()">
          Use another account
        </button>
      </mat-card-actions>
    </mat-card>
  `,
  styleUrl: '../panel.scss',
})
export class RefusedPage {
  private readonly location = inject(BrowserLocation);

  protected tryAnotherAccount(): void {
    this.location.assign(SIGN_IN_ADDRESS);
  }
}
