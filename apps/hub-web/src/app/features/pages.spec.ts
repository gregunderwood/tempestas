import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import type { HubPerson } from '@tempestas/domain';
import { BrowserLocation } from '../core/browser-location';
import { HubAuthService } from '../core/hub-auth.service';
import { VERA } from '../testing/hub-people.fixtures';
import { HomePage } from './home/home.page';
import { RefusedPage } from './refused/refused.page';
import { SignInPage } from './sign-in/sign-in.page';

function configure(person: HubPerson | null = null) {
  const location = { assign: vi.fn() };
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
    ],
  });
  return { location, auth };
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

  it('home names the person, marks the owner, and signs out', async () => {
    const { auth } = configure({ ...VERA, isOwner: true });
    const fixture = TestBed.createComponent(HomePage);
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    expect(textOf(page)).toContain('Signed in as Vera Visitor');
    expect(textOf(page)).toContain('Owner');
    expect(textOf(page)).toContain('once you add them');
    const navigate = vi
      .spyOn(TestBed.inject(Router), 'navigateByUrl')
      .mockResolvedValue(true);
    page.querySelector('button')?.click();
    await fixture.whenStable();
    expect(auth.signOut).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/sign-in');
  });

  it('home falls back to the email when the provider gave no name', () => {
    configure({ ...VERA, displayName: null });
    const fixture = TestBed.createComponent(HomePage);
    fixture.detectChanges();
    expect(textOf(fixture.nativeElement)).toContain(
      'Signed in as visitor@example.com',
    );
    expect(textOf(fixture.nativeElement)).not.toContain('Owner');
    expect(textOf(fixture.nativeElement)).toContain(
      'once the owner shares them',
    );
  });
});
