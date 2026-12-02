const SECTION_HEADING = /^## +(.+?)\s*$/;
const TOP_LEVEL_BULLET = /^[-*] +/;
const BOLD_LEAD = /^\*\*(.+?)\*\*/;
const SENTENCE_BREAK = /(?<=[.!?])\s+(?=[A-Z`"*(])/;
const MARKDOWN_LINK = /\[([^\]]*)\]\([^)]*\)/g;
const HTML_TAG = /<[^>]+>/g;
const HTML_COMMENT = /<!--[\s\S]*?-->/g;
const EMPHASIS = /\*\*|__/g;
const CODE_FENCE = /^```.*$/gm;
const BACKTICK = /`/g;
const CODE_SPAN = /(`[^`]*`)/;
const WHITESPACE_RUN = /\s+/g;
const CLAUSE_BREAKS = [': ', '; ', ' — ', ', '];
const SHORTEST_CLAUSE_WORDS = 3;
const ELLIPSIS = '…';

export function readSection(markdown, heading) {
  const lines = (markdown ?? '').split('\n');
  const start = lines.findIndex(
    (line) => SECTION_HEADING.exec(line)?.[1] === heading,
  );
  if (start === -1) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => SECTION_HEADING.test(line));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();
}

export function readBullets(sectionText) {
  const bullets = [];
  for (const line of (sectionText ?? '').split('\n')) {
    if (TOP_LEVEL_BULLET.test(line)) {
      bullets.push(line.replace(TOP_LEVEL_BULLET, ''));
    } else if (bullets.length > 0 && isContinuation(line)) {
      bullets[bullets.length - 1] += `\n${line.trim()}`;
    }
  }
  return bullets.map((bullet) => bullet.trim());
}

function isContinuation(line) {
  return line.startsWith(' ') && line.trim() !== '';
}

export function readBoldLead(text) {
  return BOLD_LEAD.exec(text.trim())?.[1] ?? null;
}

export function dropBoldLead(text) {
  return text.trim().replace(BOLD_LEAD, '').trim();
}

// Code spans keep their text as it is, so a glob such as test/**/*.ts is not read as bold.
export function toPlainText(markdown) {
  return (markdown ?? '')
    .replace(HTML_COMMENT, ' ')
    .replace(CODE_FENCE, ' ')
    .split(CODE_SPAN)
    .map((part) =>
      CODE_SPAN.test(part)
        ? part.replace(BACKTICK, '')
        : part
            .replace(MARKDOWN_LINK, '$1')
            .replace(HTML_TAG, ' ')
            .replace(EMPHASIS, ''),
    )
    .join('')
    .replace(WHITESPACE_RUN, ' ')
    .trim();
}

export function splitSentences(text) {
  return (text ?? '')
    .trim()
    .split(SENTENCE_BREAK)
    .filter((sentence) => sentence !== '');
}

export function countWords(text) {
  return (text ?? '').split(WHITESPACE_RUN).filter((word) => word !== '')
    .length;
}

export function limitWords(text, wordLimit) {
  const words = (text ?? '').split(WHITESPACE_RUN).filter((word) => word);
  if (words.length <= wordLimit) return words.join(' ');
  return `${words.slice(0, wordLimit).join(' ')}${ELLIPSIS}`;
}

export function limitToSentences(text, wordLimit) {
  const sentences = splitSentences(text);
  let kept = '';
  for (const sentence of sentences) {
    const longer = `${kept} ${sentence}`.trim();
    if (countWords(longer) > wordLimit) break;
    kept = longer;
  }
  return kept || limitWords(sentences[0] ?? text, wordLimit);
}

// A headline is the sentence's first clause that can stand alone, so it reads as a statement, not a cut-off.
export function makeHeadline(sentence, wordLimit) {
  let headline = toPlainText(sentence).replace(/[.!?]$/, '');
  for (const clauseBreak of CLAUSE_BREAKS) {
    if (countWords(headline) <= wordLimit) break;
    const clause = headline.split(clauseBreak)[0];
    if (countWords(clause) >= SHORTEST_CLAUSE_WORDS) headline = clause;
  }
  return limitWords(headline, wordLimit);
}

export function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
