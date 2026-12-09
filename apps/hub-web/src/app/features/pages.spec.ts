import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import type { ComponentFixture } from '@angular/core/testing';
import type { HubPerson, HubSite } from '@tempestas/domain';
import { BrowserLocation } from '../core/browser-location';
import { HubAuthService } from '../core/hub-auth.service';
import { HubSitesService } from '../core/hub-sites.service';
import { ELANTRIS, TALDAIN, VERA } from '../testing/hub-people.fixtures';
import { SitesPage } from './sites/sites.page';
import { RefusedPage } from './refused/refused.page';
import { SignInPage } from './sign-in/sign-in.page';

function configure(
  person: HubPerson | null = null,
  visibleSites: HubSite[] = [],
) {
  const location = { assign: vi.fn() };
  const sites = { listSites: vi.fn(async () => visibleSites) };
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
    expect(page.querySelector('a')?.getAttribute('href')).toBe('/access');
    const navigate = vi
      .spyOn(TestBed.inject(Router), 'navigateByUrl')
      .mockResolvedValue(true);
    page.querySelector('button')?.click();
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
  });
});
