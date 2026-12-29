// An offset such as "+05:00" is accepted by Intl but is not a zone: it never follows daylight saving.
const STARTS_LIKE_A_ZONE_NAME = /^[A-Za-z]/;

export function resolveIanaTimezone(name: string): string | null {
  if (!STARTS_LIKE_A_ZONE_NAME.test(name)) return null;
  try {
    return new Intl.DateTimeFormat('en', { timeZone: name }).resolvedOptions()
      .timeZone;
  } catch {
    return null;
  }
}
