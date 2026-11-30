/** A twin is a sandbox copy of a site: it must never reach real equipment. See docs/Safety.md. */
export enum SiteEnvironment {
  Production = 'production',
  Twin = 'twin',
}

/** Unset means production, so every box configured before twins existed keeps its meaning. */
export const DEFAULT_SITE_ENVIRONMENT = SiteEnvironment.Production;

const SITE_ENVIRONMENTS = new Set<unknown>(Object.values(SiteEnvironment));

export function isSiteEnvironment(value: unknown): value is SiteEnvironment {
  return SITE_ENVIRONMENTS.has(value);
}

export function isTwin(environment: SiteEnvironment | null): boolean {
  return environment === SiteEnvironment.Twin;
}
