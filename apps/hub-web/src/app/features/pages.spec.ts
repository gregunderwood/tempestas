import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import type { ComponentFixture } from '@angular/core/testing';
import type { HubPerson, HubSite } from '@tempestas/domain';
import type { LiveFeedEvent } from '../core/hub-live.service';
import { Subject } from 'rxjs';
import { BrowserLocation } from '../core/browser-location';
import { HubAuthService } from '../core/hub-auth.service';
import { HubSitesService } from '../core/hub-sites.service';
import { ELANTRIS, OWEN, TALDAIN, VERA } from '../testing/hub-people.fixtures';
import { OpenSitePage } from './open-site/open-site.page';
import { SitesPage } from './sites/sites.page';
import { RefusedPage } from './refused/refused.page';
import { SignInPage } from './sign-in/sign-in.page';

function configure(
  person: HubPerson | null = null,
  visibleSites: HubSite[] = [],
) {
  const location = { assign: vi.fn(), replace: vi.fn() };
  const pushedSites = new Subject<LiveFeedEvent<HubSite[]>>();
  const sites = {
    pushedSites,
    listSites: vi.fn(async () => visibleSites),
    watchSites: vi.fn(() => pushedSites.asObservable()),
    requestTicket: vi.fn(async (slug: string) => ({
      ticket: 'ticket-1',
      enterUrl: `https://${slug}.tempestas.app/.hub/enter?ticket=ticket-1`,
    })),
  };
  const auth = {
    person: signal(person).asReadonly(),
    loadPerson: vi.fn(async () => person),
    signOut: vi.fn(async () => undefined),
  };
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      { provide: BrowserLocation, useValue: location },
      { provide: HubAuthService, useValue: auth },
      { provide: HubSitesService, useValue: sites },
    ],
  });
  return { location, auth, sites };
}

async function render(fixture: ComponentFixture<unknown>): Promise<void> {
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
}

function buttonNamed(
  element: HTMLElement,
  name: string,
): HTMLButtonElement | undefined {
  return Array.from(element.querySelectorAll('button')).find(
    (button) => textOf(button) === name,
  );
}

function textOf(element: HTMLElement): string {
  return element.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

describe('the hub pages', () => {
  it('sign-in sends the browser to the hub to start signing in', () => {
    const { location } = configure();
    const fixture = TestBed.createComponent(SignInPage);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    expect(textOf(page)).not.toContain('could not be checked');
    page.querySelector('button')?.click();
    expect(location.assign).toHaveBeenCalledWith('/api/auth/sign-in');
  });

  it('sign-in says so when the last attempt could not be trusted', () => {
    configure();
    const fixture = TestBed.createComponent(SignInPage);
    fixture.componentRef.setInput('failed', '1');
    fixture.detectChanges();
    expect(textOf(fixture.nativeElement)).toContain('could not be checked');
  });

  it('refused explains and offers another account', () => {
    const { location } = configure();
    const fixture = TestBed.createComponent(RefusedPage);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    expect(textOf(page)).toContain("This account isn't invited");
    page.querySelector('button')?.click();
    expect(location.assign).toHaveBeenCalledWith('/api/auth/sign-in');
  });

  it('refused says when the email is unverified, and words a mismatched account as not invited', () => {
    configure();
    const fixture = TestBed.createComponent(RefusedPage);
    fixture.componentRef.setInput('reason', 'email-unverified');
    fixture.detectChanges();
    expect(textOf(fixture.nativeElement)).toContain(
      "This account's email isn't verified",
    );
    fixture.componentRef.setInput('reason', 'account-mismatch');
    fixture.detectChanges();
    expect(textOf(fixture.nativeElement)).toContain(
      "This account isn't invited",
    );
    fixture.componentRef.setInput('reason', 'toString');
    fixture.detectChanges();
    expect(textOf(fixture.nativeElement)).toContain(
      "This account isn't invited",
    );
  });

  it('sites names the person, marks the owner, lists every site with a link to manage access, and signs out', async () => {
    const { auth } = configure({ ...VERA, isOwner: true }, [TALDAIN, ELANTRIS]);
    const fixture = TestBed.createComponent(SitesPage);
    await render(fixture);
    const page: HTMLElement = fixture.nativeElement;
    expect(textOf(page)).toContain('Signed in as Vera Visitor');
    expect(textOf(page)).toContain('Owner');
    expect(textOf(page)).toContain('Your sites');
    expect(textOf(page)).toContain('Taldain');
    expect(textOf(page)).toContain('Elantris');
    expect(
      page.querySelector('a.mat-mdc-button-base')?.getAttribute('href'),
    ).toBe('/access');
    const navigate = vi
      .spyOn(TestBed.inject(Router), 'navigateByUrl')
      .mockResolvedValue(true);
    buttonNamed(page, 'Sign out')?.click();
    await fixture.whenStable();
    expect(auth.signOut).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/sign-in');
  });

  it('sites shows a viewer only their sites, by email when the provider gave no name, and no way to manage access', async () => {
    configure({ ...VERA, displayName: null }, [TALDAIN]);
    const fixture = TestBed.createComponent(SitesPage);
    await render(fixture);
    const page: HTMLElement = fixture.nativeElement;
    expect(textOf(page)).toContain('Signed in as visitor@example.com');
    expect(textOf(page)).toContain('Sites you can view');
    expect(textOf(page)).toContain('Taldain');
    expect(textOf(page)).not.toContain('Owner');
    expect(textOf(page)).not.toContain('Manage access');
  });

  it('sites opens a granted site at its own address with a fresh ticket', async () => {
    const { sites, location } = configure(VERA, [TALDAIN]);
    const fixture = TestBed.createComponent(SitesPage);
    await render(fixture);
    buttonNamed(fixture.nativeElement, 'Open')?.click();
    await fixture.whenStable();
    expect(sites.requestTicket).toHaveBeenCalledWith('taldain');
    expect(location.assign).toHaveBeenCalledWith(
      'https://taldain.tempestas.app/.hub/enter?ticket=ticket-1',
    );
  });

  it('sites lets Open be pressed again when the person comes back to a page restored from the back-forward cache', async () => {
    configure(VERA, [TALDAIN]);
    const fixture = TestBed.createComponent(SitesPage);
    await render(fixture);
    const page: HTMLElement = fixture.nativeElement;
    buttonNamed(page, 'Open')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(buttonNamed(page, 'Open')?.disabled).toBe(true);
    window.dispatchEvent(
      new PageTransitionEvent('pageshow', { persisted: true }),
    );
    fixture.detectChanges();
    expect(buttonNamed(page, 'Open')?.disabled).toBe(false);
  });

  it('sites offers the owner Open only where they hold a grant, and a way to give themselves one elsewhere', async () => {
    configure({ ...OWEN }, [ELANTRIS, TALDAIN]);
    const fixture = TestBed.createComponent(SitesPage);
    await render(fixture);
    const page: HTMLElement = fixture.nativeElement;
    const [elantris, taldain] = Array.from(
      page.querySelectorAll<HTMLElement>('li.site'),
    );
    expect(buttonNamed(elantris, 'Open')).toBeUndefined();
    expect(textOf(elantris)).toContain('Not shared with you');
    expect(elantris.querySelector('a')?.getAttribute('href')).toBe('/access');
    expect(buttonNamed(taldain, 'Open')).toBeDefined();
  });

  it('sites says why a site could not be opened', async () => {
    const { sites, location } = configure(VERA, [TALDAIN]);
    sites.requestTicket.mockRejectedValue(
      new HttpErrorResponse({
        status: 403,
        error: {
          code: 'SITE_ACCESS_DENIED',
          message: 'You have not been given access to Taldain',
        },
      }),
    );
    const fixture = TestBed.createComponent(SitesPage);
    await render(fixture);
    buttonNamed(fixture.nativeElement, 'Open')?.click();
    await render(fixture);
    expect(textOf(fixture.nativeElement)).toContain(
      'You have not been given access to Taldain',
    );
    expect(location.assign).not.toHaveBeenCalled();
  });

  it.each([
    ['site-link', 'This link no longer works'],
    ['site-access', 'You can no longer view this site'],
  ])(
    'refused explains a %s refusal and leads back to the sites',
    (reason, title) => {
      const { location } = configure();
      const fixture = TestBed.createComponent(RefusedPage);
      fixture.componentRef.setInput('reason', reason);
      fixture.detectChanges();
      const page: HTMLElement = fixture.nativeElement;
      expect(textOf(page)).toContain(title);
      buttonNamed(page, 'Back to your sites')?.click();
      expect(location.assign).toHaveBeenCalledWith('/sites');
    },
  );

  it('open-site goes on to the site with a fresh ticket, leaving itself out of the history', async () => {
    const { sites, location } = configure(VERA, [TALDAIN]);
    const fixture = TestBed.createComponent(OpenSitePage);
    fixture.componentRef.setInput('slug', 'taldain');
    await render(fixture);
    expect(textOf(fixture.nativeElement)).toContain('Opening taldain');
    expect(sites.requestTicket).toHaveBeenCalledWith('taldain');
    expect(location.replace).toHaveBeenCalledWith(
      'https://taldain.tempestas.app/.hub/enter?ticket=ticket-1',
    );
    expect(location.assign).not.toHaveBeenCalled();
  });

  it('open-site lands a refused ticket on the refused page', async () => {
    const { sites, location } = configure(VERA, []);
    sites.requestTicket.mockRejectedValue(
      new HttpErrorResponse({ status: 403 }),
    );
    const navigate = vi
      .spyOn(TestBed.inject(Router), 'navigate')
      .mockResolvedValue(true);
    const fixture = TestBed.createComponent(OpenSitePage);
    fixture.componentRef.setInput('slug', 'elantris');
    await render(fixture);
    expect(navigate).toHaveBeenCalledWith(['/refused'], {
      queryParams: { reason: 'site-link' },
      replaceUrl: true,
    });
    expect(location.replace).not.toHaveBeenCalled();
  });

  it('sites shows each site’s version and the release waiting for it', async () => {
    configure({ ...OWEN }, [ELANTRIS, TALDAIN]);
    const fixture = TestBed.createComponent(SitesPage);
    await render(fixture);
    const [elantris, taldain] = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
        'li.site',
      ),
    );
    expect(textOf(taldain)).toContain('0.3.0 · 0.4.0 available');
    expect(textOf(elantris)).toContain('0.3.0 · up to date');
  });

  it('sites follows the list the hub pushes, with no reload and no Open button anywhere new', async () => {
    const { sites } = configure(VERA, [TALDAIN]);
    const fixture = TestBed.createComponent(SitesPage);
    await render(fixture);
    expect(sites.watchSites).toHaveBeenCalledTimes(1);
    sites.pushedSites.next({
      kind: 'pushed',
      payload: [
        {
          ...TALDAIN,
          status: {
            ...TALDAIN.status,
            reach: 'unreachable',
            lastSeenAt: '2026-12-23T12:00:00.000Z',
          },
        },
      ],
    });
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    expect(textOf(page)).toContain('Not seen since 23 Dec');
    expect(textOf(page)).not.toContain('0.4.0 available');
    expect(sites.listSites).toHaveBeenCalledTimes(1);
  });

  it('sites drops every version line and says the list is no longer live once the feed ends', async () => {
    const { sites } = configure(VERA, [TALDAIN]);
    const fixture = TestBed.createComponent(SitesPage);
    await render(fixture);
    sites.pushedSites.error(new Error('The hub ended the session'));
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const alert = page.querySelector<HTMLElement>('[role="alert"]');
    expect(alert?.textContent).toContain('This list stopped updating');
    expect(textOf(page)).not.toContain('0.4.0 available');
    expect(textOf(page)).toContain(TALDAIN.displayName);
  });

  it('sites drops every version line while the feed is interrupted, and shows them again with the next list', async () => {
    const { sites } = configure(VERA, [TALDAIN]);
    const fixture = TestBed.createComponent(SitesPage);
    await render(fixture);
    sites.pushedSites.next({ kind: 'interrupted' });
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    expect(
      page.querySelector<HTMLElement>('[role="alert"]')?.textContent,
    ).toContain('This list is not updating while the hub cannot be reached');
    expect(textOf(page)).not.toContain('0.4.0 available');
    sites.pushedSites.next({ kind: 'pushed', payload: [TALDAIN] });
    fixture.detectChanges();
    expect(page.querySelector('[role="alert"]')).toBeNull();
    expect(textOf(page)).toContain('0.4.0 available');
  });

  it('sites stops listening once the page is gone', async () => {
    const { sites } = configure(VERA, [TALDAIN]);
    const fixture = TestBed.createComponent(SitesPage);
    await render(fixture);
    fixture.destroy();
    expect(sites.pushedSites.observed).toBe(false);
  });

  it('sites says so when nothing has been shared yet', async () => {
    configure(VERA, []);
    const fixture = TestBed.createComponent(SitesPage);
    await render(fixture);
    expect(textOf(fixture.nativeElement)).toContain(
      'No sites have been shared with you yet',
    );
  });

  it('sites shows the hub’s reason when the list cannot be loaded', async () => {
    const { sites } = configure(VERA, []);
    sites.listSites.mockRejectedValue(
      new HttpErrorResponse({
        status: 500,
        error: { code: 'INTERNAL', message: 'The database is away' },
      }),
    );
    const fixture = TestBed.createComponent(SitesPage);
    await render(fixture);
    expect(textOf(fixture.nativeElement)).toContain('The database is away');
    expect(sites.watchSites).not.toHaveBeenCalled();
  });
});
