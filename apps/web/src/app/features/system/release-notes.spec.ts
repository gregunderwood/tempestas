import { parseInlines, parseReleaseNotes } from './release-notes';

describe('parseReleaseNotes', () => {
  it('reads GitHub’s generated notes as a heading, a list and a paragraph', () => {
    const blocks = parseReleaseNotes(
      "## What's Changed\n* one by @someone in https://example.invalid/pull/1\n* two\n\n**Full Changelog**: https://example.invalid/compare/a...b",
    );

    expect(blocks.map((block) => block.kind)).toEqual([
      'heading',
      'list',
      'paragraph',
    ]);
    expect(blocks[1]).toEqual({
      kind: 'list',
      items: [
        [
          { kind: 'text', text: 'one by @someone in ' },
          {
            kind: 'link',
            text: 'https://example.invalid/pull/1',
            address: 'https://example.invalid/pull/1',
          },
        ],
        [{ kind: 'text', text: 'two' }],
      ],
    });
  });

  it('keeps a fenced block’s lines as code, where a # is no heading', () => {
    expect(
      parseReleaseNotes('Run:\n\n```bash\n# wait\ncat **x**\n```\nDone.'),
    ).toEqual([
      { kind: 'paragraph', inlines: [{ kind: 'text', text: 'Run:' }] },
      { kind: 'code', text: '# wait\ncat **x**' },
      { kind: 'paragraph', inlines: [{ kind: 'text', text: 'Done.' }] },
    ]);
  });

  it('joins a paragraph’s lines and splits paragraphs on blank lines', () => {
    expect(parseReleaseNotes('one\ntwo\n\nthree')).toEqual([
      { kind: 'paragraph', inlines: [{ kind: 'text', text: 'one two' }] },
      { kind: 'paragraph', inlines: [{ kind: 'text', text: 'three' }] },
    ]);
  });
});

describe('parseInlines', () => {
  it('reads bold, emphasis, code and a markdown link', () => {
    expect(parseInlines('**a** *b* `c` [d](https://e.invalid/)')).toEqual([
      { kind: 'strong', text: 'a' },
      { kind: 'text', text: ' ' },
      { kind: 'emphasis', text: 'b' },
      { kind: 'text', text: ' ' },
      { kind: 'code', text: 'c' },
      { kind: 'text', text: ' ' },
      { kind: 'link', text: 'd', address: 'https://e.invalid/' },
    ]);
  });

  it('leaves a sentence’s full stop out of a bare address', () => {
    expect(parseInlines('See https://e.invalid/x.')).toEqual([
      { kind: 'text', text: 'See ' },
      {
        kind: 'link',
        text: 'https://e.invalid/x',
        address: 'https://e.invalid/x',
      },
      { kind: 'text', text: '.' },
    ]);
  });

  it.each(['javascript:alert(1)', 'data:text/html,x', '/relative'])(
    'keeps a link to %s as its text alone',
    (address) => {
      expect(parseInlines(`[click](${address})`)).toEqual([
        { kind: 'text', text: 'click' },
      ]);
    },
  );
});
