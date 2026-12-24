import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { HUB_LIVE_EVENTS } from '@tempestas/domain';
import { BrowserLocation } from '../../core/browser-location';
import { HubAuthService } from '../../core/hub-auth.service';
import { TALDAIN, VERA } from '../../testing/hub-people.fixtures';
import { SitesPage } from './sites.page';

const INTERRUPTED_NOTICE =
  'This list is not updating while the hub cannot be reached';

const liveSocket = vi.hoisted(() => {
  const handlers = new Map<string, (payload?: unknown) => void>();
  return {
    handlers,
    active: true,
    on(event: string, handler: (payload?: unknown) => void) {
      handlers.set(event, handler);
    },
    emit(event: string, payload?: unknown) {
      handlers.get(event)?.(payload);
    },
    connect: vi.fn(),
    close: vi.fn(),
  };
});

vi.mock('socket.io-client', () => ({ io: () => liveSocket }));

function textOf(element: HTMLElement): string {
  return element.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

describe('the sites page on the real sites feed', () => {
  const auth = {
    person: signal(VERA).asReadonly(),
    isSessionCurrent: vi.fn(async () => true),
    renewSession: vi.fn(async () => true),
  };

  beforeEach(() => {
    liveSocket.handlers.clear();
    auth.renewSession.mockClear();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: BrowserLocation, useValue: { assign: vi.fn() } },
        { provide: HubAuthService, useValue: auth },
      ],
    });
  });

  it('drops the page-load versions under the notice when the first connection fails, and shows them once it connects', async () => {
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(SitesPage);
    fixture.detectChanges();
    http.expectOne('/api/sites').flush([TALDAIN]);
    await vi.waitFor(() =>
      expect(liveSocket.handlers.has('connect_error')).toBe(true),
    );
    const page: HTMLElement = fixture.nativeElement;
    fixture.detectChanges();
    expect(textOf(page)).toContain('0.4.0 available');

    liveSocket.emit('connect_error');
    fixture.detectChanges();
    expect(
      page.querySelector<HTMLElement>('[role="alert"]')?.textContent,
    ).toContain(INTERRUPTED_NOTICE);
    expect(textOf(page)).not.toContain('0.4.0 available');
    await vi.waitFor(() => expect(auth.isSessionCurrent).toHaveBeenCalled());
    expect(auth.renewSession).not.toHaveBeenCalled();

    liveSocket.emit(HUB_LIVE_EVENTS.sites, [TALDAIN]);
    fixture.detectChanges();
    expect(page.querySelector('[role="alert"]')).toBeNull();
    expect(textOf(page)).toContain('0.4.0 available');
    http.verify();
  });
});
