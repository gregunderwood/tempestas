import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { Title } from '@angular/platform-browser';
import { Router, TitleStrategy, provideRouter } from '@angular/router';
import type { EnvironmentName } from '@tempestas/domain';
import { RealtimeService } from './realtime.service';
import { SiteTitleStrategy, buildSiteTitle } from './site-title-strategy';

describe('buildSiteTitle', () => {
  it("leaves production's titles as they are, and those of a server not yet heard from", () => {
    expect(buildSiteTitle('Zones - tempestas', 'production')).toBe(
      'Zones - tempestas',
    );
    expect(buildSiteTitle('Zones - tempestas', null)).toBe('Zones - tempestas');
  });

  it("starts every virtual environment's title with its name, so a tab of one can't pass for production", () => {
    expect(buildSiteTitle('Zones - tempestas', 'staging')).toBe(
      'staging · Zones - tempestas',
    );
    expect(buildSiteTitle(undefined, 'layout-trial')).toBe(
      'layout-trial · tempestas',
    );
  });
});

describe('SiteTitleStrategy', () => {
  const environmentName = signal<EnvironmentName | null>(null);

  beforeEach(() => {
    environmentName.set(null);
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([
          { path: 'zones', title: 'Zones - tempestas', children: [] },
        ]),
        { provide: TitleStrategy, useClass: SiteTitleStrategy },
        { provide: RealtimeService, useValue: { environmentName } },
      ],
    });
  });

  it('prefixes the route title once the server names a virtual environment', async () => {
    await TestBed.inject(Router).navigateByUrl('/zones');
    TestBed.tick();
    expect(TestBed.inject(Title).getTitle()).toBe('Zones - tempestas');

    environmentName.set('staging');
    TestBed.tick();

    expect(TestBed.inject(Title).getTitle()).toBe(
      'staging · Zones - tempestas',
    );
  });
});
