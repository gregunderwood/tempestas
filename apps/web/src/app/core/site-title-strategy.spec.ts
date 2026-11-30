import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { Title } from '@angular/platform-browser';
import { Router, TitleStrategy, provideRouter } from '@angular/router';
import { SiteEnvironment } from '@tempestas/domain';
import { RealtimeService } from './realtime.service';
import { SiteTitleStrategy, buildSiteTitle } from './site-title-strategy';

describe('buildSiteTitle', () => {
  it("leaves the real site's titles as they are", () => {
    expect(buildSiteTitle('Zones - tempestas', false)).toBe(
      'Zones - tempestas',
    );
  });

  it("marks every twin title, so a tab of one can't be mistaken for the real site", () => {
    expect(buildSiteTitle('Zones - tempestas', true)).toBe(
      'SANDBOX · Zones - tempestas',
    );
    expect(buildSiteTitle(undefined, true)).toBe('SANDBOX · tempestas');
  });
});

describe('SiteTitleStrategy', () => {
  const siteEnvironment = signal<SiteEnvironment | null>(null);

  beforeEach(() => {
    siteEnvironment.set(null);
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([
          { path: 'zones', title: 'Zones - tempestas', children: [] },
        ]),
        { provide: TitleStrategy, useClass: SiteTitleStrategy },
        { provide: RealtimeService, useValue: { siteEnvironment } },
      ],
    });
  });

  it('prefixes the route title once the server says it is a twin', async () => {
    await TestBed.inject(Router).navigateByUrl('/zones');
    TestBed.tick();
    expect(TestBed.inject(Title).getTitle()).toBe('Zones - tempestas');

    siteEnvironment.set(SiteEnvironment.Twin);
    TestBed.tick();

    expect(TestBed.inject(Title).getTitle()).toBe(
      'SANDBOX · Zones - tempestas',
    );
  });
});
