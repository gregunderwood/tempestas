/** A named instance of a site. Only production may touch real equipment; see docs/Safety.md. */
export type EnvironmentName = string;

/** Reserved, and the meaning of an unset name, so every box configured before environments existed is unchanged. */
export const PRODUCTION_ENVIRONMENT: EnvironmentName = 'production';

/** Lowercase letters, digits and hyphens, starting with a letter, at most 32 characters. */
export const ENVIRONMENT_NAME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

export function isEnvironmentName(value: unknown): value is EnvironmentName {
  return typeof value === 'string' && ENVIRONMENT_NAME_PATTERN.test(value);
}

/** Decided from the name alone, so no second flag can disagree with it. Null is not yet known. */
export function isVirtualEnvironment(name: EnvironmentName | null): boolean {
  return name !== null && name !== PRODUCTION_ENVIRONMENT;
}
