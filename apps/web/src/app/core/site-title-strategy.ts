import { Injectable, effect, inject, signal } from '@angular/core';
import { Title } from '@angular/platform-browser';
import { TitleStrategy, type RouterStateSnapshot } from '@angular/router';
import { isTwin } from '@tempestas/domain';
import { RealtimeService } from './realtime.service';

export const TWIN_TITLE_PREFIX = 'SANDBOX · ';
const UNTITLED_PAGE = 'tempestas';

export function buildSiteTitle(
  routeTitle: string | undefined,
  isTwinSite: boolean,
): string {
  const title = routeTitle ?? UNTITLED_PAGE;
  return isTwinSite ? `${TWIN_TITLE_PREFIX}${title}` : title;
}

// A twin's tab must not pass for the real site's, so every route title carries the prefix.
@Injectable({ providedIn: 'root' })
export class SiteTitleStrategy extends TitleStrategy {
  private readonly title = inject(Title);
  private readonly realtime = inject(RealtimeService);
  private readonly routeTitle = signal<string | undefined>(undefined);

  constructor() {
    super();
    effect(() =>
      this.title.setTitle(
        buildSiteTitle(
          this.routeTitle(),
          isTwin(this.realtime.siteEnvironment()),
        ),
      ),
    );
  }

  override updateTitle(snapshot: RouterStateSnapshot): void {
    this.routeTitle.set(this.buildTitle(snapshot));
  }
}
