import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { HUB_PAGE_PATHS, type HubRefusal } from '@tempestas/domain';
import { BrowserLocation } from '../../core/browser-location';
import { SIGN_IN_ADDRESS } from '../../core/hub-auth.service';

interface RefusalAction {
  label: string;
  address: string;
}

interface RefusalWording {
  title: string;
  detail: string;
  nextStep: string;
  action: RefusalAction;
}

const USE_ANOTHER_ACCOUNT: RefusalAction = {
  label: 'Use another account',
  address: SIGN_IN_ADDRESS,
};

const BACK_TO_SITES: RefusalAction = {
  label: 'Back to your sites',
  address: HUB_PAGE_PATHS.sites,
};

const NOT_INVITED_WORDING: RefusalWording = {
  title: "This account isn't invited",
  detail:
    'The hub only lets in people its owner has invited, and the account you chose is not one of them. Nothing about it was kept.',
  nextStep:
    'If you were invited under another address, sign in with that account instead.',
  action: USE_ANOTHER_ACCOUNT,
};

const REFUSAL_WORDING: Record<HubRefusal, RefusalWording> = {
  'email-unverified': {
    title: "This account's email isn't verified",
    detail:
      "The hub only matches an invitation to an address the provider has verified, and this account's address is not. Nothing about it was kept.",
    nextStep:
      'Verify the address with your provider, or sign in with another account.',
    action: USE_ANOTHER_ACCOUNT,
  },
  'not-invited': NOT_INVITED_WORDING,
  // Saying more would tell whoever now holds the address that it was invited.
  'account-mismatch': NOT_INVITED_WORDING,
  'site-link': {
    title: 'This link no longer works',
    detail:
      'A link to a site works once, for a few seconds, and only while you still have access to that site.',
    nextStep: 'Open the site again from your list of sites.',
    action: BACK_TO_SITES,
  },
  'site-access': {
    title: 'You can no longer view this site',
    detail:
      'Your access to it has ended: the owner took it back, you signed out of the hub, or it lapsed after a while.',
    nextStep:
      'Open the site again from your list of sites, or ask the owner for access.',
    action: BACK_TO_SITES,
  },
};

@Component({
  selector: 'hub-refused-page',
  imports: [MatButtonModule, MatCardModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mat-card appearance="outlined" class="panel">
      <mat-card-header>
        <mat-card-title>{{ wording().title }}</mat-card-title>
      </mat-card-header>
      <mat-card-content>
        <p class="detail">{{ wording().detail }}</p>
        <p class="detail">{{ wording().nextStep }}</p>
      </mat-card-content>
      <mat-card-actions>
        <button mat-stroked-button type="button" (click)="takeAction()">
          {{ wording().action.label }}
        </button>
      </mat-card-actions>
    </mat-card>
  `,
  styleUrl: '../panel.scss',
})
export class RefusedPage {
  private readonly location = inject(BrowserLocation);
  /** Bound from the `reason` query the hub adds when it turns a sign-in away. */
  readonly reason = input<string | undefined>();

  protected readonly wording = computed(() => wordingFor(this.reason()));

  protected takeAction(): void {
    this.location.assign(this.wording().action.address);
  }
}

function wordingFor(refusal: string | null | undefined): RefusalWording {
  return isKnownRefusal(refusal)
    ? REFUSAL_WORDING[refusal]
    : NOT_INVITED_WORDING;
}

function isKnownRefusal(
  refusal: string | null | undefined,
): refusal is HubRefusal {
  return (
    typeof refusal === 'string' &&
    Object.prototype.hasOwnProperty.call(REFUSAL_WORDING, refusal)
  );
}
