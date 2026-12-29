const RELEASE_VERSION_PATTERN =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

interface ReleaseVersion {
  numbers: [number, number, number];
  prereleaseParts: string[] | null;
}

/** A release tag's version without its v: `v0.5.0` is `0.5.0`; null for anything else. */
export function readReleaseTagVersion(tag: string): string | null {
  return /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag) ? tag.slice(1) : null;
}

/** Semantic version order, build metadata ignored, so a checkout's 0.4.0+3.gec887cd is 0.4.0; null when either is not one. */
export function compareReleaseVersions(
  first: string,
  second: string,
): number | null {
  const firstVersion = parseReleaseVersion(first);
  const secondVersion = parseReleaseVersion(second);
  if (!firstVersion || !secondVersion) {
    return null;
  }
  for (let index = 0; index < firstVersion.numbers.length; index += 1) {
    const order = firstVersion.numbers[index] - secondVersion.numbers[index];
    if (order !== 0) {
      return Math.sign(order);
    }
  }
  return comparePrereleases(
    firstVersion.prereleaseParts,
    secondVersion.prereleaseParts,
  );
}

function parseReleaseVersion(text: string): ReleaseVersion | null {
  const match = RELEASE_VERSION_PATTERN.exec(text);
  if (!match) {
    return null;
  }
  return {
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    prereleaseParts: match[4]?.split('.') ?? null,
  };
}

// A final release sorts above its own pre-releases: 1.2.0-rc.2 < 1.2.0-rc.10 < 1.2.0.
function comparePrereleases(
  first: string[] | null,
  second: string[] | null,
): number {
  if (!first || !second) {
    return rankFinal(first) - rankFinal(second);
  }
  const length = Math.max(first.length, second.length);
  for (let index = 0; index < length; index += 1) {
    const order = comparePrereleasePart(first[index], second[index]);
    if (order !== 0) {
      return order;
    }
  }
  return 0;
}

function rankFinal(prereleaseParts: string[] | null): number {
  return prereleaseParts ? 0 : 1;
}

function comparePrereleasePart(
  first: string | undefined,
  second: string | undefined,
): number {
  if (first === undefined || second === undefined) {
    return first === undefined ? -1 : 1;
  }
  const isFirstNumber = /^\d+$/.test(first);
  const isSecondNumber = /^\d+$/.test(second);
  if (isFirstNumber && isSecondNumber) {
    return Math.sign(Number(first) - Number(second));
  }
  if (isFirstNumber !== isSecondNumber) {
    return isFirstNumber ? -1 : 1;
  }
  return first < second ? -1 : first > second ? 1 : 0;
}
