import { Injectable, effect, inject, signal } from '@angular/core';
import { Title } from '@angular/platform-browser';
import { TitleStrategy, type RouterStateSnapshot } from '@angular/router';
import { isVirtualEnvironment, type EnvironmentName } from '@tempestas/domain';
import { RealtimeService } from './realtime.service';

const TITLE_SEPARATOR = ' · ';
const UNTITLED_PAGE = 'tempestas';

export function buildSiteTitle(
  routeTitle: string | undefined,
  environmentName: EnvironmentName | null,
): string {
  const title = routeTitle ?? UNTITLED_PAGE;
  return environmentName !== null && isVirtualEnvironment(environmentName)
    ? `${environmentName}${TITLE_SEPARATOR}${title}`
    : title;
}

// A virtual environment's tab must not pass for production's, so every route title starts with its name.
@Injectable({ providedIn: 'root' })
export class SiteTitleStrategy extends TitleStrategy {
  private readonly title = inject(Title);
  private readonly realtime = inject(RealtimeService);
  private readonly routeTitle = signal<string | undefined>(undefined);

  constructor() {
    super();
    effect(() =>
      this.title.setTitle(
        buildSiteTitle(this.routeTitle(), this.realtime.environmentName()),
      ),
    );
  }

  override updateTitle(snapshot: RouterStateSnapshot): void {
    this.routeTitle.set(this.buildTitle(snapshot));
  }
}
