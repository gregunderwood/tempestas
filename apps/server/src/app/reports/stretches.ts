/** A stretch of time, end exclusive. */
export interface Stretch {
  fromMs: number;
  toMs: number;
}

/** Oldest first, with overlapping and touching stretches joined. */
export function mergeStretches(stretches: readonly Stretch[]): Stretch[] {
  const sorted = [...stretches]
    .filter((stretch) => stretch.toMs > stretch.fromMs)
    .sort((first, second) => first.fromMs - second.fromMs);
  const merged: Stretch[] = [];
  for (const stretch of sorted) {
    const previous = merged[merged.length - 1];
    if (previous && stretch.fromMs <= previous.toMs) {
      previous.toMs = Math.max(previous.toMs, stretch.toMs);
    } else {
      merged.push({ ...stretch });
    }
  }
  return merged;
}

/** The time in both, from merged stretches on each side. */
export function intersectStretches(
  first: readonly Stretch[],
  second: readonly Stretch[],
): Stretch[] {
  return mergeStretches(
    first.flatMap((firstStretch) =>
      second.map((secondStretch) => ({
        fromMs: Math.max(firstStretch.fromMs, secondStretch.fromMs),
        toMs: Math.min(firstStretch.toMs, secondStretch.toMs),
      })),
    ),
  );
}

export function measureStretches(stretches: readonly Stretch[]): number {
  return mergeStretches(stretches).reduce(
    (totalMs, stretch) => totalMs + stretch.toMs - stretch.fromMs,
    0,
  );
}
