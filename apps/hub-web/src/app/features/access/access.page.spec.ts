import { HttpErrorResponse } from '@angular/common/http';
import { provideZonelessChangeDetection } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import type { HubSiteAccess } from '@tempestas/domain';
import { HubSitesService } from '../../core/hub-sites.service';
import {
  buildAccess,
  NIA,
  OWEN,
  VERA,
} from '../../testing/hub-people.fixtures';
import { AccessPage } from './access.page';

function configure(access: HubSiteAccess[] = buildAccess()) {
  const sites = {
    listAccess: vi.fn(async () => access),
    listPeople: vi.fn(async () => [OWEN, VERA, NIA]),
    grantViewer: vi.fn(async () => access[1].grants[0]),
    revoke: vi.fn(async () => undefined),
  };
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      provideNoopAnimations(),
      provideRouter([]),
      { provide: HubSitesService, useValue: sites },
    ],
  });
  return sites;
}

function settlePendingRequests(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve));
}

async function render(fixture: ComponentFixture<AccessPage>): Promise<void> {
  fixture.detectChanges();
  await settlePendingRequests();
  await fixture.whenStable();
  fixture.detectChanges();
}

function textOf(element: Element | null): string {
  return element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

function siteCard(page: HTMLElement, displayName: string): HTMLElement {
  const card = [...page.querySelectorAll<HTMLElement>('mat-card')].find(
    (candidate) =>
      textOf(candidate.querySelector('mat-card-title')) === displayName,
  );
  if (!card) {
    throw new Error(`No card for ${displayName}`);
  }
  return card;
}

function buttonIn(card: HTMLElement, label: string): HTMLButtonElement {
  const button = [...card.querySelectorAll('button')].find(
    (candidate) => textOf(candidate) === label,
  );
  if (!button) {
    throw new Error(`No ${label} button`);
  }
  return button;
}

describe('the access page', () => {
  it('shows each site with its leader, its viewers and its history', async () => {
    configure();
    const fixture = TestBed.createComponent(AccessPage);
    await render(fixture);
    const taldain = siteCard(fixture.nativeElement, 'Taldain');
    expect(textOf(taldain)).toContain('taldain · leader at 100.64.0.50');
    expect(textOf(taldain)).toContain('visitor@example.com');
    expect(textOf(taldain)).toContain(
      'owner@example.com granted viewer to visitor@example.com',
    );
    const elantris = siteCard(fixture.nativeElement, 'Elantris');
    expect(textOf(elantris)).toContain('Nobody has been given access yet.');
    expect(textOf(elantris)).toContain('No changes yet.');
  });

  it('offers only invited people who are not the owner and hold no grant there', async () => {
    configure();
    const fixture = TestBed.createComponent(AccessPage);
    await render(fixture);
    const page = fixture.componentInstance as unknown as {
      candidatesFor(entry: HubSiteAccess): { email: string }[];
    };
    const [elantris, taldain] = buildAccess();
    expect(page.candidatesFor(taldain).map((person) => person.email)).toEqual([
      NIA.email,
    ]);
    expect(page.candidatesFor(elantris).map((person) => person.email)).toEqual([
      VERA.email,
      NIA.email,
    ]);
  });

  it('grants viewer to the person chosen, only once one is chosen, then reloads', async () => {
    const sites = configure();
    const fixture = TestBed.createComponent(AccessPage);
    await render(fixture);
    const elantris = siteCard(fixture.nativeElement, 'Elantris');
    const give = buttonIn(elantris, 'Give viewer access');
    expect(give.disabled).toBe(true);
    const page = fixture.componentInstance as unknown as {
      choose(entry: HubSiteAccess, email: string): void;
    };
    page.choose(buildAccess()[0], VERA.email);
    fixture.detectChanges();
    expect(give.disabled).toBe(false);
    give.click();
    await render(fixture);
    expect(sites.grantViewer).toHaveBeenCalledWith('elantris', VERA.email);
    expect(sites.listAccess).toHaveBeenCalledTimes(2);
  });

  it('revokes a viewer, then reloads', async () => {
    const sites = configure();
    const fixture = TestBed.createComponent(AccessPage);
    await render(fixture);
    buttonIn(siteCard(fixture.nativeElement, 'Taldain'), 'Revoke').click();
    await render(fixture);
    expect(sites.revoke).toHaveBeenCalledWith('taldain', VERA.id);
    expect(sites.listAccess).toHaveBeenCalledTimes(2);
  });

  it('shows the hub’s reason when a change is refused', async () => {
    const sites = configure();
    sites.revoke.mockRejectedValue(
      new HttpErrorResponse({
        status: 404,
        error: {
          code: 'NOT_FOUND',
          message: 'That person holds no grant on taldain',
        },
      }),
    );
    const fixture = TestBed.createComponent(AccessPage);
    await render(fixture);
    buttonIn(siteCard(fixture.nativeElement, 'Taldain'), 'Revoke').click();
    await render(fixture);
    expect(textOf(fixture.nativeElement)).toContain(
      'That person holds no grant on taldain',
    );
  });

  it('says so when no site is entered yet, and apologises when the hub gives no reason', async () => {
    const sites = configure([]);
    sites.listPeople.mockRejectedValueOnce(new Error('offline'));
    const fixture = TestBed.createComponent(AccessPage);
    await render(fixture);
    expect(textOf(fixture.nativeElement)).toContain(
      'could not do that just now',
    );
    await fixture.componentInstance.ngOnInit();
    fixture.detectChanges();
    expect(textOf(fixture.nativeElement)).toContain('No sites are entered yet');
  });
});
