/** A run of release-notes text, as GitHub writes it in markdown; rendered as text, so any HTML in it stays text. */
export type NotesInline =
  | { kind: 'text' | 'strong' | 'emphasis' | 'code'; text: string }
  | { kind: 'link'; text: string; address: string };

export type NotesBlock =
  | { kind: 'heading'; inlines: NotesInline[] }
  | { kind: 'paragraph'; inlines: NotesInline[] }
  | { kind: 'list'; items: NotesInline[][] }
  | { kind: 'code'; text: string };

const CODE_FENCE_LINE = /^\s{0,3}(```|~~~)/;
const HEADING_LINE = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/;
const LIST_ITEM_LINE = /^\s*[*+-]\s+(.*)$/;
// A markdown link, bold, code, emphasis or a bare address, whichever comes first.
const INLINE_PATTERN =
  /\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|\*\*([^*]+)\*\*|`([^`]+)`|(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])|(https?:\/\/[^\s<>()]+)/g;
const LINKABLE_ADDRESS = /^https?:\/\//i;
// GitHub's sentences end an address with a full stop or comma that is not part of it.
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

/** The unsigned notes as blocks the page renders itself: headings, lists, paragraphs, code, emphasis and http(s) links only. */
export function parseReleaseNotes(markdown: string): NotesBlock[] {
  const blocks: NotesBlock[] = [];
  let paragraphLines: string[] = [];
  let codeLines: string[] | null = null;
  const endParagraph = (): void => {
    if (paragraphLines.length > 0) {
      blocks.push({
        kind: 'paragraph',
        inlines: parseInlines(paragraphLines.join(' ')),
      });
      paragraphLines = [];
    }
  };
  for (const line of markdown.split(/\r?\n/)) {
    if (CODE_FENCE_LINE.test(line)) {
      endParagraph();
      if (codeLines) {
        blocks.push({ kind: 'code', text: codeLines.join('\n') });
      }
      codeLines = codeLines ? null : [];
      continue;
    }
    if (codeLines) {
      codeLines.push(line);
      continue;
    }
    const heading = HEADING_LINE.exec(line);
    const listItem = LIST_ITEM_LINE.exec(line);
    if (heading) {
      endParagraph();
      blocks.push({ kind: 'heading', inlines: parseInlines(heading[1]) });
    } else if (listItem) {
      endParagraph();
      addListItem(blocks, parseInlines(listItem[1]));
    } else if (line.trim() === '') {
      endParagraph();
    } else {
      paragraphLines.push(line.trim());
    }
  }
  endParagraph();
  if (codeLines) {
    blocks.push({ kind: 'code', text: codeLines.join('\n') });
  }
  return blocks;
}

function addListItem(blocks: NotesBlock[], item: NotesInline[]): void {
  const last = blocks[blocks.length - 1];
  if (last?.kind === 'list') {
    last.items.push(item);
    return;
  }
  blocks.push({ kind: 'list', items: [item] });
}

export function parseInlines(text: string): NotesInline[] {
  const inlines: NotesInline[] = [];
  let readUpTo = 0;
  for (const match of text.matchAll(INLINE_PATTERN)) {
    const start = match.index ?? 0;
    addText(inlines, text.slice(readUpTo, start));
    readUpTo = start + match[0].length;
    const [, linkText, linkAddress, strong, code, emphasis, bareAddress] =
      match;
    if (linkText !== undefined) {
      addLink(inlines, linkText, linkAddress);
    } else if (strong !== undefined) {
      inlines.push({ kind: 'strong', text: strong });
    } else if (code !== undefined) {
      inlines.push({ kind: 'code', text: code });
    } else if (emphasis !== undefined) {
      inlines.push({ kind: 'emphasis', text: emphasis });
    } else {
      const address = bareAddress.replace(TRAILING_PUNCTUATION, '');
      addLink(inlines, address, address);
      readUpTo = start + address.length;
    }
  }
  addText(inlines, text.slice(readUpTo));
  return inlines;
}

// Any other scheme, such as javascript:, stays as its text.
function addLink(inlines: NotesInline[], text: string, address: string): void {
  if (LINKABLE_ADDRESS.test(address)) {
    inlines.push({ kind: 'link', text, address });
    return;
  }
  addText(inlines, text);
}

function addText(inlines: NotesInline[], text: string): void {
  if (text === '') return;
  const last = inlines[inlines.length - 1];
  if (last?.kind === 'text') {
    last.text += text;
    return;
  }
  inlines.push({ kind: 'text', text });
}
