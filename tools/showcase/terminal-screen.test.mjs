import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ANSI_COLOURS,
  TerminalScreen,
  paletteColour,
} from './terminal-screen.mjs';

function createScreen(columns = 10, rows = 3) {
  return new TerminalScreen({ columns, rows });
}

function readRowText(screen, row) {
  return screen
    .readStyledRows()
    [row].map((run) => run.text)
    .join('')
    .trimEnd();
}

describe('a terminal screen', () => {
  it('prints lines as a pty sends them', () => {
    const screen = createScreen();
    screen.write('one\r\ntwo\r\n');
    assert.equal(screen.readTranscript(), 'one\ntwo');
  });

  it('overwrites a line after a carriage return, as a progress bar does', () => {
    const screen = createScreen();
    screen.write('10%\r50%\r100%\r\n');
    assert.equal(screen.readTranscript(), '100%');
  });

  it('wraps a line longer than the screen is wide', () => {
    const screen = createScreen(4, 3);
    screen.write('abcdefg');
    assert.equal(screen.readTranscript(), 'abcd\nefg');
  });

  it('keeps what scrolls off the top in the transcript', () => {
    const screen = createScreen(10, 2);
    screen.write('1\r\n2\r\n3\r\n4');
    assert.equal(readRowText(screen, 0), '3');
    assert.equal(readRowText(screen, 1), '4');
    assert.equal(screen.readTranscript(), '1\n2\n3\n4');
  });

  it('erases to the end of the line', () => {
    const screen = createScreen();
    screen.write('abcdef\r\u001b[3C\u001b[K');
    assert.equal(screen.readTranscript(), 'abc');
  });

  it('erases the whole screen', () => {
    const screen = createScreen();
    screen.write('one\r\ntwo\u001b[2J\u001b[Hnew');
    assert.equal(screen.readTranscript(), 'new');
  });

  it('colours text and resets the colour', () => {
    const screen = createScreen();
    screen.write('\u001b[1;32mok\u001b[0m done');
    const [coloured, plain] = screen.readStyledRows()[0];
    assert.equal(coloured.text, 'ok');
    assert.equal(coloured.style.foreground, ANSI_COLOURS[2]);
    assert.equal(coloured.style.isBold, true);
    assert.equal(plain.style.foreground, null);
    assert.equal(plain.text.trimEnd(), ' done');
  });

  it('reads 256-colour and true-colour codes', () => {
    const screen = createScreen();
    screen.write('\u001b[38;5;196ma\u001b[48;2;1;2;3mb');
    const [red, onDark] = screen.readStyledRows()[0];
    assert.equal(red.style.foreground, '#ff0000');
    assert.equal(onDark.style.background, '#010203');
  });

  it('finishes an escape sequence split between two writes', () => {
    const screen = createScreen();
    screen.write('\u001b[3');
    screen.write('1mred');
    assert.equal(
      screen.readStyledRows()[0][0].style.foreground,
      ANSI_COLOURS[1],
    );
    assert.equal(screen.readTranscript(), 'red');
  });

  it('ignores a window title and a hidden cursor', () => {
    const screen = createScreen();
    screen.write('\u001b]0;title\u0007\u001b[?25lshown');
    assert.equal(screen.readTranscript(), 'shown');
  });
});

describe('the alternate screen', () => {
  it('brings back the main screen when a full-screen program leaves', () => {
    const screen = new TerminalScreen({ columns: 20, rows: 4 });
    screen.write('$ menu\r\n');
    screen.write('\u001b[?1049h\u001b[2J\u001b[Hthe menu\r\n\r\n\r\n\r\nmore');
    screen.write('\u001b[?1049ljoin\r\n$ ');
    assert.equal(screen.readTranscript(), '$ menu\njoin\n$');
  });

  it('keeps what was above a full-screen program that never left', () => {
    const screen = new TerminalScreen({ columns: 20, rows: 2 });
    screen.write('$ menu\r\n\u001b[?1049h\u001b[HMenu box');
    assert.equal(screen.readTranscript(), '$ menu\n\nMenu box');
  });

  it('keeps nothing the program drew in the transcript', () => {
    const screen = new TerminalScreen({ columns: 20, rows: 2 });
    screen.write('\u001b[?1049hone\r\ntwo\r\nthree\u001b[?1049l');
    assert.equal(screen.readTranscript(), '');
  });
});

describe('a scrolling region', () => {
  // As apt draws it: the rows above the last scroll, and its bar is drawn on the last row between a cursor save and restore.
  function drawProgress(screen, percent) {
    screen.write(`\u001b7\u001b[4;0fProgress: ${percent}\u001b8`);
  }

  function startAptLikeRun() {
    const screen = createScreen(20, 4);
    screen.write('$ apt\r\n\u001b7\u001b[0;3r\u001b8\u001b[1A');
    return screen;
  }

  it('scrolls only its own rows, leaving a bar pinned below them', () => {
    const screen = startAptLikeRun();
    for (const step of ['one', 'two', 'three', 'four']) {
      screen.write(`\r\nSetting up ${step}`);
      drawProgress(screen, `${step.length}0%`);
    }
    assert.deepEqual(
      [0, 1, 2, 3].map((row) => readRowText(screen, row)),
      [
        'Setting up two',
        'Setting up three',
        'Setting up four',
        'Progress: 40%',
      ],
    );
  });

  it('keeps the scrolled lines in the transcript, and drops the bar once erased', () => {
    const screen = startAptLikeRun();
    for (const step of ['one', 'two', 'three', 'four']) {
      screen.write(`\r\nSetting up ${step}`);
      drawProgress(screen, '50%');
    }
    screen.write('\u001b7\u001b[0;4r\u001b8\r\n\u001b[J$ ');
    assert.equal(
      screen.readTranscript(),
      '$ apt\nSetting up one\nSetting up two\nSetting up three\nSetting up four\n$',
    );
  });

  it('drops lines scrolled off a region that starts below the top', () => {
    const screen = createScreen(10, 4);
    screen.write('title\u001b[2;4r\u001b[4;1Hone\r\ntwo\r\nthree');
    assert.equal(readRowText(screen, 0), 'title');
    assert.equal(screen.readTranscript(), 'title\none\ntwo\nthree');
    screen.write('\r\nfour');
    assert.equal(screen.readTranscript(), 'title\ntwo\nthree\nfour');
  });

  it('ignores a region with its edges the wrong way round', () => {
    const screen = createScreen(10, 3);
    screen.write('\u001b[3;2rone\r\ntwo\r\nthree\r\nfour');
    assert.equal(screen.readTranscript(), 'one\ntwo\nthree\nfour');
  });
});

describe('saving the cursor', () => {
  for (const [description, save, restore] of [
    ['ESC 7 and ESC 8', '\u001b7', '\u001b8'],
    ['CSI s and CSI u', '\u001b[s', '\u001b[u'],
  ]) {
    it(`returns to where it was, in the same colour, with ${description}`, () => {
      const screen = createScreen(10, 3);
      screen.write(`\u001b[31mab${save}\u001b[0m\u001b[3;1Hbar${restore}c`);
      assert.equal(readRowText(screen, 0), 'abc');
      assert.equal(
        screen.readStyledRows()[0][0].style.foreground,
        ANSI_COLOURS[1],
      );
    });
  }
});

describe('the 256-colour palette', () => {
  it('starts with the sixteen ANSI colours, then the cube, then the greys', () => {
    assert.equal(paletteColour(1), ANSI_COLOURS[1]);
    assert.equal(paletteColour(16), '#000000');
    assert.equal(paletteColour(231), '#ffffff');
    assert.equal(paletteColour(232), '#080808');
  });
});
