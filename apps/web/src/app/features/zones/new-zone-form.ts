import { ZONE_SLUG_PATTERN, type CreateZonePayload } from '@tempestas/domain';

export interface NewZoneFormValue {
  displayName: string;
  slug: string;
  timezone: string;
}

export function readCreateZonePayload(
  value: NewZoneFormValue,
): CreateZonePayload {
  return {
    displayName: value.displayName.trim(),
    slug: value.slug.trim(),
    timezone: value.timezone.trim(),
  };
}

// The server checks the same, and says why; this only keeps Create off until it would pass.
export function describeNewZoneProblem(value: NewZoneFormValue): string | null {
  const payload = readCreateZonePayload(value);
  if (payload.displayName === '') return 'Give the zone a name.';
  if (!ZONE_SLUG_PATTERN.test(payload.slug)) {
    return 'The slug is lowercase letters and digits joined by single hyphens, such as seed-room.';
  }
  if (payload.timezone === '') return 'Choose a timezone.';
  return null;
}

export function listTimezoneNames(): string[] {
  const intl = Intl as { supportedValuesOf?: (key: 'timeZone') => string[] };
  return intl.supportedValuesOf?.('timeZone') ?? [];
}
