import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import {
  SITE_CONTEXT_PATH,
  type HubSiteContext,
  type HubSiteLink,
} from '@tempestas/domain';
import { firstValueFrom } from 'rxjs';
import { buildRequestContext, IN_BACKGROUND } from './background-request';

const WEB_ADDRESS_PATTERN = /^https?:\/\//;

/** Whether a hub stands in front of this dashboard, asked once: on the LAN or over Tailscale nothing answers, and nothing changes. */
@Injectable({ providedIn: 'root' })
export class HubContextService {
  private readonly http = inject(HttpClient);
  private readonly loaded = signal<HubSiteContext | null>(null);

  readonly context = this.loaded.asReadonly();

  async load(): Promise<void> {
    this.loaded.set(await this.askHub());
  }

  private async askHub(): Promise<HubSiteContext | null> {
    try {
      const body = await firstValueFrom(
        this.http.get(SITE_CONTEXT_PATH, {
          responseType: 'text',
          context: buildRequestContext(IN_BACKGROUND),
        }),
      );
      return readHubSiteContext(body);
    } catch {
      return null;
    }
  }
}

/** The leader answers this path with its own page, so anything but the hub's exact answer means no hub. */
export function readHubSiteContext(body: string): HubSiteContext | null {
  try {
    const parsed: unknown = JSON.parse(body);
    return isHubSiteContext(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isHubSiteContext(value: unknown): value is HubSiteContext {
  if (!isRecord(value) || !isRecord(value['site'])) return false;
  return (
    isText(value['site']['slug']) &&
    isText(value['site']['displayName']) &&
    isWebAddress(value['allSitesAddress']) &&
    Array.isArray(value['otherSites']) &&
    value['otherSites'].every(isHubSiteLink)
  );
}

function isHubSiteLink(value: unknown): value is HubSiteLink {
  return (
    isRecord(value) &&
    isText(value['slug']) &&
    isText(value['displayName']) &&
    isWebAddress(value['openAddress'])
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isWebAddress(value: unknown): value is string {
  return typeof value === 'string' && WEB_ADDRESS_PATTERN.test(value);
}
