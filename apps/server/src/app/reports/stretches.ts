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

/** The time in both, oldest first, in one sweep over the two sides. */
export function intersectStretches(
  first: readonly Stretch[],
  second: readonly Stretch[],
): Stretch[] {
  const firstMerged = mergeStretches(first);
  const secondMerged = mergeStretches(second);
  const overlaps: Stretch[] = [];
  let firstIndex = 0;
  let secondIndex = 0;
  while (firstIndex < firstMerged.length && secondIndex < secondMerged.length) {
    const firstStretch = firstMerged[firstIndex];
    const secondStretch = secondMerged[secondIndex];
    const overlap = {
      fromMs: Math.max(firstStretch.fromMs, secondStretch.fromMs),
      toMs: Math.min(firstStretch.toMs, secondStretch.toMs),
    };
    if (overlap.toMs > overlap.fromMs) overlaps.push(overlap);
    if (firstStretch.toMs < secondStretch.toMs) firstIndex += 1;
    else secondIndex += 1;
  }
  return overlaps;
}

export function measureStretches(stretches: readonly Stretch[]): number {
  return mergeStretches(stretches).reduce(
    (totalMs, stretch) => totalMs + stretch.toMs - stretch.fromMs,
    0,
  );
}
