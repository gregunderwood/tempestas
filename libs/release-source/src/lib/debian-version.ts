const EQUAL = 0;
const DIGITS_AT_START = /^\d+/;
const NON_DIGITS_AT_START = /^\D+/;

/** As dpkg orders versions: negative when the first is older, positive when newer, 0 when the same. */
export function compareDebianVersions(first: string, second: string): number {
  const [firstEpoch, firstRest] = splitEpoch(first);
  const [secondEpoch, secondRest] = splitEpoch(second);
  if (firstEpoch !== secondEpoch) {
    return Math.sign(firstEpoch - secondEpoch);
  }
  const [firstUpstream, firstRevision] = splitRevision(firstRest);
  const [secondUpstream, secondRevision] = splitRevision(secondRest);
  return (
    compareVersionPart(firstUpstream, secondUpstream) ||
    compareVersionPart(firstRevision, secondRevision)
  );
}

function splitEpoch(version: string): [number, string] {
  const colon = version.indexOf(':');
  if (colon < 0) {
    return [0, version];
  }
  return [Number(version.slice(0, colon)), version.slice(colon + 1)];
}

function splitRevision(version: string): [string, string] {
  const dash = version.lastIndexOf('-');
  if (dash < 0) {
    return [version, ''];
  }
  return [version.slice(0, dash), version.slice(dash + 1)];
}

// Alternating runs of non-digits, compared by dpkg's character order, and digits, compared as numbers.
function compareVersionPart(first: string, second: string): number {
  let firstRest = first;
  let secondRest = second;
  while (firstRest !== '' || secondRest !== '') {
    const firstText = takeMatch(firstRest, NON_DIGITS_AT_START);
    const secondText = takeMatch(secondRest, NON_DIGITS_AT_START);
    const textOrder = compareNonDigitRuns(firstText, secondText);
    if (textOrder !== EQUAL) {
      return textOrder;
    }
    firstRest = firstRest.slice(firstText.length);
    secondRest = secondRest.slice(secondText.length);

    const firstDigits = takeMatch(firstRest, DIGITS_AT_START);
    const secondDigits = takeMatch(secondRest, DIGITS_AT_START);
    const numberOrder = Number(firstDigits || 0) - Number(secondDigits || 0);
    if (numberOrder !== EQUAL) {
      return Math.sign(numberOrder);
    }
    firstRest = firstRest.slice(firstDigits.length);
    secondRest = secondRest.slice(secondDigits.length);
  }
  return EQUAL;
}

function takeMatch(text: string, pattern: RegExp): string {
  return pattern.exec(text)?.[0] ?? '';
}

function compareNonDigitRuns(first: string, second: string): number {
  const length = Math.max(first.length, second.length);
  for (let index = 0; index < length; index += 1) {
    const order = rankCharacter(first[index]) - rankCharacter(second[index]);
    if (order !== EQUAL) {
      return Math.sign(order);
    }
  }
  return EQUAL;
}

// dpkg's order: ~ before the end of the run, the end before letters, letters before everything else.
const TILDE_RANK = -1;
const END_RANK = 0;
const NON_LETTER_OFFSET = 256;

function rankCharacter(character: string | undefined): number {
  if (character === undefined) {
    return END_RANK;
  }
  if (character === '~') {
    return TILDE_RANK;
  }
  const code = character.charCodeAt(0);
  return /[A-Za-z]/.test(character) ? code : code + NON_LETTER_OFFSET;
}
