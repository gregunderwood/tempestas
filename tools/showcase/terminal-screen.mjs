// A small terminal screen: enough of what a pty prints (text, colours, carriage returns, cursor moves and saves, erases, the alternate screen and scrolling regions) to draw a recorded command's frames and its transcript.

const ESCAPE = '\u001b';
const BELL = '\u0007';
const TAB_WIDTH = 8;
const CONTROL_SEQUENCE_FINAL = /[@-~]/;
const DEFAULT_PARAMETER = 1;
const EXTENDED_COLOUR = 38;
const EXTENDED_BACKGROUND = 48;
const PALETTE_COLOUR_MODE = 5;
const RGB_COLOUR_MODE = 2;
const PRIVATE_MODE_PREFIX = '?';
const ALTERNATE_SCREEN_MODES = new Set([47, 1047, 1049]);
const SET_MODE = 'h';
const RESET_MODE = 'l';
// Sequences such as the kitty keyboard's CSI >1u reuse finals this screen acts on, so any other private prefix is ignored.
const IGNORED_PRIVATE_PREFIXES = new Set(['<', '=', '>']);

export const ANSI_COLOURS = [
  '#1d1f21',
  '#e06c75',
  '#98c379',
  '#e5c07b',
  '#61afef',
  '#c678dd',
  '#56b6c2',
  '#d7dae0',
  '#5c6370',
  '#ff7a85',
  '#b5e890',
  '#ffd68a',
  '#82c4ff',
  '#de9bf0',
  '#7fd4de',
  '#ffffff',
];
const COLOUR_CUBE_START = 16;
const GREY_RAMP_START = 232;
const GREY_RAMP_DARKEST = 8;
const GREY_RAMP_STEP = 10;
const COLOUR_CUBE_LEVELS = [0, 95, 135, 175, 215, 255];

const PLAIN_STYLE = Object.freeze({
  foreground: null,
  background: null,
  isBold: false,
  isDim: false,
  isItalic: false,
  isUnderline: false,
  isInverse: false,
});

// Each range picks one of eight colours: 30–37 and 40–47 the normal ones, 90–97 and 100–107 the bright ones.
const COLOUR_CODE_RANGES = [
  { firstCode: 30, key: 'foreground', firstColour: 0 },
  { firstCode: 40, key: 'background', firstColour: 0 },
  { firstCode: 90, key: 'foreground', firstColour: 8 },
  { firstCode: 100, key: 'background', firstColour: 8 },
];

const SGR_ATTRIBUTES = {
  1: { isBold: true },
  2: { isDim: true },
  3: { isItalic: true },
  4: { isUnderline: true },
  7: { isInverse: true },
  22: { isBold: false, isDim: false },
  23: { isItalic: false },
  24: { isUnderline: false },
  27: { isInverse: false },
  39: { foreground: null },
  49: { background: null },
};

export function paletteColour(index) {
  if (index < COLOUR_CUBE_START) return ANSI_COLOURS[index];
  if (index >= GREY_RAMP_START) {
    const level =
      GREY_RAMP_DARKEST + (index - GREY_RAMP_START) * GREY_RAMP_STEP;
    return toHexColour(level, level, level);
  }
  const cubeIndex = index - COLOUR_CUBE_START;
  const side = COLOUR_CUBE_LEVELS.length;
  return toHexColour(
    COLOUR_CUBE_LEVELS[Math.floor(cubeIndex / (side * side)) % side],
    COLOUR_CUBE_LEVELS[Math.floor(cubeIndex / side) % side],
    COLOUR_CUBE_LEVELS[cubeIndex % side],
  );
}

function toHexColour(red, green, blue) {
  return `#${[red, green, blue].map((level) => level.toString(16).padStart(2, '0')).join('')}`;
}

export class TerminalScreen {
  constructor({ columns, rows }) {
    this.columns = columns;
    this.rows = rows;
    this.lines = [...Array(rows)].map(() => this.createBlankLine());
    this.scrolledOff = [];
    this.cursorRow = 0;
    this.cursorColumn = 0;
    this.isWrapPending = false;
    this.style = PLAIN_STYLE;
    this.unfinishedSequence = '';
    this.savedMainScreen = null;
    this.scrollTop = 0;
    this.scrollBottom = rows - 1;
    this.savedCursor = null;
  }

  write(text) {
    let remaining = this.unfinishedSequence + text;
    this.unfinishedSequence = '';
    while (remaining.length > 0) {
      const consumed = remaining.startsWith(ESCAPE)
        ? this.readEscapeSequence(remaining)
        : this.readCharacter(remaining);
      if (consumed === 0) {
        this.unfinishedSequence = remaining;
        return;
      }
      remaining = remaining.slice(consumed);
    }
  }

  // Each visible row as runs of text that share a style, for drawing a frame.
  readStyledRows() {
    return this.lines.map((line) => groupIntoRuns(line));
  }

  // Everything printed, scrolled off or still on screen, without trailing blank lines.
  readTranscript() {
    const mainScreenUnderneath = this.savedMainScreen?.lines ?? [];
    const allLines = [
      ...this.scrolledOff,
      ...[...mainScreenUnderneath, ...this.lines].map((line) =>
        readLineText(line),
      ),
    ];
    while (allLines.length > 0 && allLines.at(-1) === '') allLines.pop();
    return allLines.join('\n');
  }

  createBlankLine() {
    return [...Array(this.columns)].map(() => this.createBlankCell());
  }

  createBlankCell() {
    return { character: ' ', style: PLAIN_STYLE };
  }

  readCharacter(text) {
    const character = String.fromCodePoint(text.codePointAt(0));
    this.handleCharacter(character);
    return character.length;
  }

  handleCharacter(character) {
    if (character === '\n') return this.feedLine();
    if (character === '\r') return this.returnCarriage();
    if (character === '\b')
      return this.moveCursorTo(this.cursorRow, this.cursorColumn - 1);
    if (character === '\t') return this.moveToNextTabStop();
    if (character === BELL || character < ' ') return undefined;
    return this.printCharacter(character);
  }

  printCharacter(character) {
    if (this.isWrapPending) {
      this.returnCarriage();
      this.feedLine();
    }
    this.lines[this.cursorRow][this.cursorColumn] = {
      character,
      style: this.style,
    };
    if (this.cursorColumn === this.columns - 1) {
      this.isWrapPending = true;
      return;
    }
    this.cursorColumn += 1;
  }

  feedLine() {
    this.isWrapPending = false;
    if (this.cursorRow === this.scrollBottom) {
      this.scrollRegionUp();
      return;
    }
    if (this.cursorRow < this.rows - 1) this.cursorRow += 1;
  }

  // Only a region that starts at the top row scrolls lines off the screen; one below it, such as above a pinned progress bar, drops them.
  scrollRegionUp() {
    const [lineScrolledOff] = this.lines.splice(this.scrollTop, 1);
    if (this.scrollTop === 0 && !this.isOnAlternateScreen()) {
      this.scrolledOff.push(readLineText(lineScrolledOff));
    }
    this.lines.splice(this.scrollBottom, 0, this.createBlankLine());
  }

  // A zero or missing edge means the screen's own, as terminals read it.
  setScrollRegion(parameters) {
    const top = (parameters[0] || 1) - 1;
    const bottom = Math.min(parameters[1] || this.rows, this.rows) - 1;
    if (top >= bottom) return;
    this.scrollTop = top;
    this.scrollBottom = bottom;
    this.moveCursorTo(0, 0);
  }

  saveCursor() {
    this.savedCursor = {
      row: this.cursorRow,
      column: this.cursorColumn,
      style: this.style,
      isWrapPending: this.isWrapPending,
    };
  }

  // With nothing saved, a terminal restores to the top-left in the plain style.
  restoreCursor() {
    const saved = this.savedCursor ?? {
      row: 0,
      column: 0,
      style: PLAIN_STYLE,
      isWrapPending: false,
    };
    this.moveCursorTo(saved.row, saved.column);
    this.style = saved.style;
    this.isWrapPending = saved.isWrapPending;
  }

  // Inside a scrolling region, up and down stop at its edges; outside it, at the screen's.
  moveCursorUp(count) {
    const topmost = this.cursorRow >= this.scrollTop ? this.scrollTop : 0;
    this.moveCursorTo(
      Math.max(this.cursorRow - count, topmost),
      this.cursorColumn,
    );
  }

  moveCursorDown(count) {
    const bottommost =
      this.cursorRow <= this.scrollBottom ? this.scrollBottom : this.rows - 1;
    this.moveCursorTo(
      Math.min(this.cursorRow + count, bottommost),
      this.cursorColumn,
    );
  }

  returnCarriage() {
    this.isWrapPending = false;
    this.cursorColumn = 0;
  }

  moveToNextTabStop() {
    const nextStop =
      (Math.floor(this.cursorColumn / TAB_WIDTH) + 1) * TAB_WIDTH;
    this.moveCursorTo(this.cursorRow, nextStop);
  }

  moveCursorTo(row, column) {
    this.isWrapPending = false;
    this.cursorRow = clamp(row, 0, this.rows - 1);
    this.cursorColumn = clamp(column, 0, this.columns - 1);
  }

  // Returns how many characters the sequence took, or 0 when it is cut off and continues in the next write.
  readEscapeSequence(text) {
    if (text.length < 2) return 0;
    if (text[1] === '[') return this.readControlSequence(text);
    if (text[1] === ']') return readOperatingSystemCommand(text);
    const escapes = {
      7: () => this.saveCursor(),
      8: () => this.restoreCursor(),
    };
    escapes[text[1]]?.();
    return 2;
  }

  readControlSequence(text) {
    for (let position = 2; position < text.length; position += 1) {
      if (CONTROL_SEQUENCE_FINAL.test(text[position])) {
        this.runControlSequence(text.slice(2, position), text[position]);
        return position + 1;
      }
    }
    return 0;
  }

  runControlSequence(parameterText, final) {
    if (parameterText.startsWith(PRIVATE_MODE_PREFIX)) {
      this.setPrivateModes(parameterText.slice(1), final);
      return;
    }
    if (IGNORED_PRIVATE_PREFIXES.has(parameterText[0])) return;
    const parameters = parameterText
      .split(';')
      .map((parameter) => (parameter === '' ? null : Number(parameter)));
    const first = parameters[0] ?? DEFAULT_PARAMETER;
    const hasNoParameters = parameterText === '';
    const controlSequences = {
      m: () => this.applyGraphicRendition(parameters),
      A: () => this.moveCursorUp(first),
      B: () => this.moveCursorDown(first),
      C: () => this.moveCursorTo(this.cursorRow, this.cursorColumn + first),
      D: () => this.moveCursorTo(this.cursorRow, this.cursorColumn - first),
      E: () => {
        this.moveCursorDown(first);
        this.returnCarriage();
      },
      F: () => {
        this.moveCursorUp(first);
        this.returnCarriage();
      },
      G: () => this.moveCursorTo(this.cursorRow, first - 1),
      d: () => this.moveCursorTo(first - 1, this.cursorColumn),
      H: () => this.moveCursorTo(first - 1, (parameters[1] ?? 1) - 1),
      f: () => this.moveCursorTo(first - 1, (parameters[1] ?? 1) - 1),
      K: () => this.eraseInLine(parameters[0] ?? 0),
      J: () => this.eraseInDisplay(parameters[0] ?? 0),
      r: () => this.setScrollRegion(parameters),
      s: () => hasNoParameters && this.saveCursor(),
      u: () => hasNoParameters && this.restoreCursor(),
    };
    controlSequences[final]?.();
  }

  // A full-screen program such as a menu draws on the alternate screen, and leaving it brings back what was there before.
  setPrivateModes(parameterText, final) {
    const isAlternateScreen = parameterText
      .split(';')
      .some((parameter) => ALTERNATE_SCREEN_MODES.has(Number(parameter)));
    if (!isAlternateScreen) return;
    if (final === SET_MODE) this.enterAlternateScreen();
    if (final === RESET_MODE) this.leaveAlternateScreen();
  }

  isOnAlternateScreen() {
    return this.savedMainScreen !== null;
  }

  enterAlternateScreen() {
    if (this.isOnAlternateScreen()) return;
    this.savedMainScreen = {
      lines: this.lines,
      cursorRow: this.cursorRow,
      cursorColumn: this.cursorColumn,
    };
    this.lines = [...Array(this.rows)].map(() => this.createBlankLine());
  }

  leaveAlternateScreen() {
    if (!this.isOnAlternateScreen()) return;
    ({
      lines: this.lines,
      cursorRow: this.cursorRow,
      cursorColumn: this.cursorColumn,
    } = this.savedMainScreen);
    this.savedMainScreen = null;
    this.isWrapPending = false;
  }

  applyGraphicRendition(parameters) {
    const codes = parameters.map((parameter) => parameter ?? 0);
    if (codes.length === 0) codes.push(0);
    let style = this.style;
    for (let position = 0; position < codes.length; position += 1) {
      const code = codes[position];
      if (code === EXTENDED_COLOUR || code === EXTENDED_BACKGROUND) {
        const { colour, length } = readExtendedColour(codes, position + 1);
        const key = code === EXTENDED_COLOUR ? 'foreground' : 'background';
        style = { ...style, [key]: colour };
        position += length;
        continue;
      }
      style = applyGraphicCode(style, code);
    }
    this.style = style;
  }

  eraseInLine(mode) {
    const line = this.lines[this.cursorRow];
    const [start, end] = describeEraseRange(
      mode,
      this.cursorColumn,
      this.columns,
    );
    for (let column = start; column < end; column += 1) {
      line[column] = this.createBlankCell();
    }
  }

  eraseInDisplay(mode) {
    const [start, end] = describeEraseRange(mode, this.cursorRow, this.rows);
    this.eraseInLine(mode);
    for (let row = start; row < end; row += 1) {
      if (row !== this.cursorRow) this.lines[row] = this.createBlankLine();
    }
  }
}

// An erase runs from the cursor to the end (0), from the start to the cursor (1), or across everything (2 and 3).
function describeEraseRange(mode, cursor, size) {
  if (mode === 0) return [cursor, size];
  if (mode === 1) return [0, cursor + 1];
  return [0, size];
}

function readOperatingSystemCommand(text) {
  for (let position = 2; position < text.length; position += 1) {
    if (text[position] === BELL) return position + 1;
    if (text[position] === ESCAPE && text[position + 1] === '\\') {
      return position + 2;
    }
  }
  return 0;
}

function readExtendedColour(codes, start) {
  if (codes[start] === PALETTE_COLOUR_MODE) {
    return { colour: paletteColour(codes[start + 1] ?? 0), length: 2 };
  }
  if (codes[start] === RGB_COLOUR_MODE) {
    const [red, green, blue] = codes.slice(start + 1, start + 4);
    return { colour: toHexColour(red ?? 0, green ?? 0, blue ?? 0), length: 4 };
  }
  return { colour: null, length: 0 };
}

function applyGraphicCode(style, code) {
  if (code === 0) return PLAIN_STYLE;
  if (SGR_ATTRIBUTES[code]) return { ...style, ...SGR_ATTRIBUTES[code] };
  const colourRange = COLOUR_CODE_RANGES.find(
    (range) => code >= range.firstCode && code < range.firstCode + 8,
  );
  if (!colourRange) return style;
  const colour =
    ANSI_COLOURS[colourRange.firstColour + code - colourRange.firstCode];
  return { ...style, [colourRange.key]: colour };
}

function groupIntoRuns(line) {
  const runs = [];
  for (const cell of line) {
    const lastRun = runs.at(-1);
    if (lastRun && lastRun.style === cell.style) {
      lastRun.text += cell.character;
    } else {
      runs.push({ text: cell.character, style: cell.style });
    }
  }
  return runs;
}

function readLineText(line) {
  return line
    .map((cell) => cell.character)
    .join('')
    .trimEnd();
}

function clamp(value, lowest, highest) {
  return Math.min(Math.max(value, lowest), highest);
}
