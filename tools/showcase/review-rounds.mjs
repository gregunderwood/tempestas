import {
  capitalize,
  readBoldLead,
  splitSentences,
  toPlainText,
} from './markdown-text.mjs';

export const RATINGS = {
  blocking: 'blocking',
  important: 'important',
  nit: 'nit',
};
export const HARDENING_RATINGS = [RATINGS.blocking, RATINGS.important];
export const OUTCOMES = {
  fixed: 'fixed',
  partlyFixed: 'partly fixed',
  declined: 'declined',
  left: 'left',
  unanswered: 'unanswered',
};
export const ANSWER_LABELS = {
  [OUTCOMES.fixed]: 'Fixed',
  [OUTCOMES.partlyFixed]: 'Partly fixed',
  [OUTCOMES.declined]: 'Declined',
  [OUTCOMES.left]: 'Left',
};
export const UNANSWERED_TEXT = 'The answer is not on the PR.';
export const ROUND_CAP = 3;

const REVIEW_ROUND_OPENING = /^\s*(?:#{1,3}\s*)?Review round (\d+)\b/i;
const ROUND_ANSWER_OPENING =
  /^\s*(?:#{1,3}\s*)?(?:Answering review round (\d+)|Round (\d+) (nits? )?(?:addressed|answered))\b/i;
const NITS_ADDRESSED_OPENING =
  /^\s*(?:#{1,3}\s*)?(?:Decision and )?nits? addressed\b/i;
const BULLET = /^[-*] /;
// A bold numbered paragraph or a rated heading is one finding, with any bullets under it as its detail.
const ITEM_READERS = [
  {
    pattern: /^(\d+)\. +(.*)$/,
    read: ([, number, text]) => ({ number: Number(number), text }),
  },
  {
    pattern: /^\*\*(\d+)\.\s+(.*)$/,
    read: ([, number, text]) => ({
      number: Number(number),
      text: `**${text}`,
      isParagraph: true,
    }),
  },
  {
    pattern: /^\*\*(\d+)\.\*\*\s+(.*)$/,
    read: ([, number, text]) => ({
      number: Number(number),
      text,
      isParagraph: true,
    }),
  },
  { pattern: /^[-*] +(.*)$/, read: ([, text]) => ({ number: null, text }) },
  {
    pattern: /^#{2,4}\s+(blocking|important|nits?)\s*[:—,-]\s*(.+)$/i,
    read: ([, rating, summary]) => ({
      number: null,
      text: `**${rating}**: **${summary.trim()}**`,
      isParagraph: true,
    }),
  },
  {
    pattern:
      /^\|\s*(\d+)\s*\|\s*(blocking|important|nits?)\s*\|\s*(.*?)\s*\|?\s*$/i,
    read: ([, number, rating, cell]) => ({
      number: Number(number),
      text: cell,
      rowRating: RATINGS_BY_WORD[rating.toLowerCase()],
    }),
  },
];
const INLINE_RATING = /^\*\*(blocking|important|nits?)\b/i;
const BARE_RATING = /^\*\*(blocking|important|nits?)\*\*[:,]?\s*/i;
const RATING_INSIDE_BOLD = /^\*\*(blocking|important|nits?)\s*[—:,-]\s*/i;
const RATED_ITEM_LINE = /^\s*(?:[-*]|\d+\.)\s+\*\*(blocking|important)\b/gim;
const HARDENING_RATING_MENTION =
  /\*\*(?:blocking|important)\b|^#{2,6}\s*(?:blocking|important)\b/im;
const ROUND_COUNT = /Count:\s*(\d+) blocking,\s*(\d+) important/i;
const RATING_LABEL =
  /^(?:#{2,6} +(blocking|important|nits?)|\*\*(blocking|important|nits?)\*\*:?)$/i;
const ITEM_LIST_END = /^(Count:|#{1,6} |\*\*[^*]+\*\*:?\s*$)/;
const ANSWER_OUTCOME =
  /\b(partly fixed|partially fixed|not fixed|fixed|declined|left|kept|added|done)\b/i;
const ANSWER_RATING = /\b(blocking|important|nits?)\b/i;
const ANSWER_RATING_REACH = 40;
const ANSWER_OUTCOME_LEAD =
  /^(?:\*\*)?(?:fixed|left|declined|added|done)\b(?:[^`.:]|`[^`]*`)*?[.:](?:\*\*)?(?=\s|$)\s*/i;
const LEAD_SEPARATOR = String.raw`(?:[.:]|\s*[—–]|\s+-)`;
const BARE_OUTCOME_LEAD = new RegExp(
  `^(?:partly fixed|partially fixed|not fixed|fixed|left|declined|added|done|kept)${LEAD_SEPARATOR}(?=\\s|$)\\s*`,
  'i',
);
const CODE_SPAN_REFERENCE = /`[^`]*`/;
const ISSUE_REFERENCE = /#\d+/;
const COMMIT_REFERENCE = /(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/;
const VERSION_REFERENCE = /v?\d+(?:\.\d+)+/;
const FILE_REFERENCE =
  /(?:[A-Z][\w-]* ){0,3}[\w/-]+(?:\.[\w-]+)*\.[A-Za-z][\w-]+/;
const URL_REFERENCE = /<?https?:\/\/[^\s<>]+?>?/;
const DIR_REFERENCE = /[\w-]+(?:\/[\w.-]+)+/;
const NAMED_THING_REFERENCE =
  /the(?: (?!(?:and|by|so|to|with|because|since|now|as)\b)[\w-]+){1,3}/;
const REFERENCE_TERM = [
  CODE_SPAN_REFERENCE,
  URL_REFERENCE,
  ISSUE_REFERENCE,
  COMMIT_REFERENCE,
  VERSION_REFERENCE,
  FILE_REFERENCE,
  DIR_REFERENCE,
  NAMED_THING_REFERENCE,
]
  .map((reference) => reference.source)
  .join('|');
const REFERENCES = `(?:${REFERENCE_TERM})(?:(?:,\\s*(?:and\\s+)?|\\s+and\\s+)(?:${REFERENCE_TERM}))*`;
const FIXED_IN_LEAD = new RegExp(
  `^(?:[Pp]artly fixed|[Pp]artially fixed|[Ff]ixed|[Aa]dded|[Dd]one) in ${REFERENCES}${LEAD_SEPARATOR}(?=\\s+\\S)\\s*`,
);
const AUTOLINK = /<(https?:\/\/[^\s<>]+)>/g;
const LEADING_URL = /^(https?:\/\/\S+?)([.,:;]?)(?=\s|$)\s*/;
const SENTENCE_GLUE = /^[:;,—-]\s*/;
const STARTS_LOWERCASE = /^[a-z]/;
const LINKED_THINGS = [
  { pattern: /#issuecomment-\d+$/, name: 'comment' },
  { pattern: /#discussion_r\d+$/, name: 'comment' },
  { pattern: /\/commit\/[0-9a-f]+$/i, name: 'commit' },
  { pattern: /\/pull\/\d+/, name: 'pull request' },
  { pattern: /\/issues\/\d+/, name: 'issue' },
];
const LINKED_THING_FALLBACK = 'page';
const LOCATION_LEAD =
  /^(?:`[^`]*`(?:\s*\([^)]*\))?(?:,?\s*(?:and\s+)?`[^`]*`)*)\s*:\s+/;
const FIX_REQUEST = /\*\*Fix:\*\*/;
const CODE_SPAN = /`[^`]*`/g;
const PARENTHESES = /\([^)]*\)/g;
const LOCATION_LOOKING_CODE = /`([^`\s]*[/.][^`\s]*)`/;
const LOCATION_SENTENCE_WORDS_AT_MOST = 3;
const OUTCOMES_BY_ANSWER_WORD = {
  fixed: OUTCOMES.fixed,
  added: OUTCOMES.fixed,
  done: OUTCOMES.fixed,
  'partly fixed': OUTCOMES.partlyFixed,
  'partially fixed': OUTCOMES.partlyFixed,
  'not fixed': OUTCOMES.declined,
  declined: OUTCOMES.declined,
  left: OUTCOMES.left,
  kept: OUTCOMES.left,
};
const RATINGS_BY_WORD = {
  blocking: RATINGS.blocking,
  important: RATINGS.important,
  nit: RATINGS.nit,
  nits: RATINGS.nit,
};

export function isReviewRound(commentBody) {
  return REVIEW_ROUND_OPENING.test(commentBody ?? '');
}

export function isNitsAddressed(commentBody) {
  const answer = ROUND_ANSWER_OPENING.exec(commentBody ?? '');
  return Boolean(answer?.[3]) || NITS_ADDRESSED_OPENING.test(commentBody ?? '');
}

export function isRoundAnswer(commentBody) {
  return (
    ROUND_ANSWER_OPENING.test(commentBody ?? '') || isNitsAddressed(commentBody)
  );
}

export function readReviewRounds(comments) {
  return comments
    .filter((comment) => isReviewRound(comment.body))
    .map((comment) => ({
      round: readRoundNumber(comment.body),
      findings: parseFindings(comment.body),
      unreadReason: describeUnreadFindings(comment.body),
    }));
}

function readRoundNumber(commentBody) {
  return Number(REVIEW_ROUND_OPENING.exec(commentBody)[1]);
}

// Reviews here rate an item inline, in or beside its bold lead, or list items under a rating heading.
export function parseFindings(commentBody) {
  return numberByRating(
    readListItems(commentBody).flatMap(({ number, text, labelRating }) => {
      const inlineWord = INLINE_RATING.exec(text)?.[1];
      const rating = inlineWord
        ? RATINGS_BY_WORD[inlineWord.toLowerCase()]
        : labelRating;
      if (!rating) return [];
      return [
        {
          number,
          rating,
          isRatedInline: Boolean(inlineWord),
          text: dropRating(text),
        },
      ];
    }),
  );
}

function dropRating(text) {
  if (BARE_RATING.test(text)) return text.replace(BARE_RATING, '');
  return text.replace(RATING_INSIDE_BOLD, '**');
}

// A round whose ratings could not all be read must not pass for a round with no findings.
function describeUnreadFindings(commentBody) {
  const findings = parseFindings(commentBody);
  const hardeningCount = findings.filter(isHardening).length;
  const ratedLineCount = [...commentBody.matchAll(RATED_ITEM_LINE)].length;
  const inlineHardeningCount = findings.filter(
    (finding) => isHardening(finding) && finding.isRatedInline,
  ).length;
  if (ratedLineCount > inlineHardeningCount) {
    return `${ratedLineCount} items are rated blocking or important, but only ${inlineHardeningCount} could be read`;
  }
  if (hardeningCount === 0 && HARDENING_RATING_MENTION.test(commentBody)) {
    return 'it rates something blocking or important, but no such finding could be read';
  }
  const count = ROUND_COUNT.exec(commentBody);
  const countedHardening = count ? Number(count[1]) + Number(count[2]) : null;
  if (countedHardening !== null && countedHardening !== hardeningCount) {
    return `its count says ${countedHardening} blocking or important, but ${hardeningCount} could be read`;
  }
  return null;
}

export function parseAnswers(commentBody) {
  return numberByRating(
    readListItems(commentBody).flatMap(({ number, text, labelRating }) => {
      const firstLine = text.split('\n')[0];
      const outcomeWord = ANSWER_OUTCOME.exec(firstLine)?.[1];
      if (!outcomeWord) return [];
      const ratingWord = ANSWER_RATING.exec(readAnswerLead(firstLine))?.[1];
      return [
        {
          number,
          rating: ratingWord
            ? RATINGS_BY_WORD[ratingWord.toLowerCase()]
            : labelRating,
          outcome: OUTCOMES_BY_ANSWER_WORD[outcomeWord.toLowerCase()],
          text: dropAnswerLead(text),
        },
      ];
    }),
  );
}

// A rating named after the answer's bold lead is part of its explanation, not the finding it answers.
function readAnswerLead(firstLine) {
  return readBoldLead(firstLine) ?? firstLine.slice(0, ANSWER_RATING_REACH);
}

// Many reasons open "Left the ..." or "Fixed in the module by ...", so with no bold lead only a bare "Left." or a "Fixed in <reference>:" with more after it counts as one.
function dropAnswerLead(text) {
  const lead = readBoldLead(text);
  if (lead) {
    const afterLead = text.slice(lead.length + 4).replace(/^[\s:.,—-]+/, '');
    return afterLead.replace(ANSWER_OUTCOME_LEAD, '');
  }
  return text.replace(BARE_OUTCOME_LEAD, '').replace(FIXED_IN_LEAD, '');
}

function numberByRating(items) {
  const seenByRating = new Map();
  return items.map((item) => {
    const ordinal = (seenByRating.get(item.rating) ?? 0) + 1;
    seenByRating.set(item.rating, ordinal);
    return { ...item, ordinalInRating: ordinal };
  });
}

function readListItems(commentBody) {
  const items = [];
  let labelRating = null;
  for (const line of (commentBody ?? '').split('\n')) {
    const item = readListItem(line);
    const openItem = items.at(-1);
    if (
      item &&
      openItem?.isParagraph &&
      !openItem.hasEnded &&
      BULLET.test(line)
    ) {
      openItem.text += `\n${line}`;
    } else if (item) {
      items.push({ ...item, labelRating: item.rowRating ?? labelRating });
    } else if (ITEM_LIST_END.test(line)) {
      labelRating = readRatingLabel(line);
      if (items.length > 0) items.at(-1).hasEnded = true;
    } else if (items.length > 0 && !items.at(-1).hasEnded) {
      items.at(-1).text += `\n${line}`;
    }
  }
  return items.map((item, index) => ({
    number: item.number ?? index + 1,
    text: item.text.trim(),
    labelRating: item.labelRating,
  }));
}

function readListItem(line) {
  for (const { pattern, read } of ITEM_READERS) {
    const match = pattern.exec(line);
    if (match) return read(match);
  }
  return null;
}

function readRatingLabel(line) {
  const label = RATING_LABEL.exec(line.trim());
  const word = (label?.[1] ?? label?.[2])?.toLowerCase();
  return RATINGS_BY_WORD[word] ?? null;
}

export function describeReviewState(comments) {
  const loopComments = comments.filter(isReviewLoopComment);
  const lastRoundIndex = loopComments.findLastIndex((comment) =>
    isReviewRound(comment.body),
  );
  if (lastRoundIndex === -1) {
    return describeOpen('there is no "Review round" comment yet');
  }
  const lastRound = loopComments[lastRoundIndex].body;
  const round = readRoundNumber(lastRound);
  const unreadReason = describeUnreadFindings(lastRound);
  if (unreadReason) {
    return describeOpen(
      `cannot read review round ${round}'s findings: ${unreadReason}`,
    );
  }
  const findings = parseFindings(lastRound);
  const openFindings = findings.filter(isHardening);
  const laterAnswers = loopComments.slice(lastRoundIndex + 1);
  if (findings.length === 0) {
    return describeEnded(`review round ${round} found nothing`);
  }
  if (openFindings.length === 0) {
    return laterAnswers.length > 0
      ? describeEnded(
          `review round ${round} found only nits, and they are answered`,
        )
      : describeOpen(
          `review round ${round} found only nits, and their "Nits addressed" is not posted yet`,
        );
  }
  if (isCappedRoundAllFixed(round, openFindings, laterAnswers)) {
    return {
      hasEnded: true,
      isCapped: true,
      reason: `review round ${round} reached the round-${ROUND_CAP} cap, and every blocking and important finding in it is answered fixed`,
    };
  }
  return describeOpen(
    `review round ${round} has ${openFindings.length} blocking or important findings, and is not at the round-${ROUND_CAP} cap with each answered fixed`,
  );
}

function describeOpen(reason) {
  return { hasEnded: false, isCapped: false, reason };
}

function describeEnded(reason) {
  return { hasEnded: true, isCapped: false, reason };
}

function isReviewLoopComment(comment) {
  return isReviewRound(comment.body) || isRoundAnswer(comment.body);
}

// The round-3 cap is Greg's rule for unattended runs, not the review-round skill's.
function isCappedRoundAllFixed(round, openFindings, laterAnswers) {
  if (round < ROUND_CAP || laterAnswers.length === 0) return false;
  const answers = laterAnswers.flatMap((comment) => parseAnswers(comment.body));
  return openFindings.every(
    (finding) => findAnswer(finding, answers)?.outcome === OUTCOMES.fixed,
  );
}

export function listHardeningFindings(comments) {
  const answersByRound = readAnswersByRound(comments);
  return readReviewRounds(comments).flatMap(({ round, findings }) =>
    findings.filter(isHardening).map((finding) => {
      const answer = findAnswer(finding, answersByRound.get(round) ?? []);
      return {
        round,
        number: finding.number,
        rating: finding.rating,
        location: findLocation(finding.text),
        problem: describeProblem(finding.text),
        outcome: answer?.outcome ?? OUTCOMES.unanswered,
        fix: answer ? describeFix(answer.text) : null,
      };
    }),
  );
}

// Some answers restart their numbers for each rating, so a rated answer is matched by its place among that rating.
function findAnswer(finding, answers) {
  const ratedAnswer = answers.find(
    (answer) =>
      answer.rating === finding.rating &&
      answer.ordinalInRating === finding.ordinalInRating,
  );
  if (ratedAnswer) return ratedAnswer;
  return answers.find(
    (answer) => !answer.rating && answer.number === finding.number,
  );
}

function isHardening(finding) {
  return HARDENING_RATINGS.includes(finding.rating);
}

function readAnswersByRound(comments) {
  const answersByRound = new Map();
  let latestRound = null;
  for (const comment of comments) {
    if (isReviewRound(comment.body)) {
      latestRound = readRoundNumber(comment.body);
      continue;
    }
    if (!isRoundAnswer(comment.body)) continue;
    const opening = ROUND_ANSWER_OPENING.exec(comment.body);
    const round = Number(opening?.[1] ?? opening?.[2] ?? latestRound);
    answersByRound.set(round, [
      ...(answersByRound.get(round) ?? []),
      ...parseAnswers(comment.body),
    ]);
  }
  return answersByRound;
}

function findLocation(findingText) {
  return LOCATION_LOOKING_CODE.exec(findingText)?.[1] ?? null;
}

// A finding opens with a bold summary, or with where it is and then what is wrong; the slide wants the what.
function describeProblem(findingText) {
  const summary = readBoldLead(findingText);
  const [problemText] = findingText.split(FIX_REQUEST);
  const firstLine = problemText.split('\n')[0];
  const source =
    summary && !isOnlyLocation(summary)
      ? summary
      : firstLine.slice(summary ? summary.length + 4 : 0);
  const sentences = splitSentences(
    source
      .trim()
      .replace(/^[:.,—-]\s*/, '')
      .replace(LOCATION_LEAD, ''),
  );
  const problem =
    sentences.find((sentence) => !isOnlyLocation(sentence)) ?? sentences[0];
  const plainProblem = toPlainText(problem ?? '');
  return isCodeFirst(problem) ? plainProblem : capitalize(plainProblem);
}

function isCodeFirst(sentence) {
  return (sentence ?? '').trimStart().startsWith('`');
}

function isOnlyLocation(sentence) {
  const withoutCode = sentence.replace(CODE_SPAN, '').replace(PARENTHESES, '');
  const words = toPlainText(withoutCode)
    .split(' ')
    .filter((word) => /[a-z]/i.test(word));
  return words.length <= LOCATION_SENTENCE_WORDS_AT_MOST;
}

// The slide and its narration both read this, so a link that opens a fix is read as words here, once.
function describeFix(answerText) {
  const plain = toPlainText(
    answerText.replace(/^\s*[-*] +/gm, '').replace(AUTOLINK, '$1'),
  );
  const leadingUrl = LEADING_URL.exec(plain);
  if (!leadingUrl) return readFirstSentence(plain);
  const [urlWithSeparator, url, separator] = leadingUrl;
  const afterUrl = plain.slice(urlWithSeparator.length);
  const linkedThing = `A linked ${nameLinkedThing(url)}`;
  if (afterUrl === '') return `${linkedThing}.`;
  if (isUrlTheSubject(separator, afterUrl)) {
    return readFirstSentence(`${linkedThing} ${afterUrl}`);
  }
  return capitalize(readFirstSentence(afterUrl.replace(SENTENCE_GLUE, '')));
}

function isUrlTheSubject(separator, afterUrl) {
  return separator === '' && STARTS_LOWERCASE.test(afterUrl);
}

function nameLinkedThing(url) {
  return (
    LINKED_THINGS.find(({ pattern }) => pattern.test(url))?.name ??
    LINKED_THING_FALLBACK
  );
}

function readFirstSentence(plainText) {
  return splitSentences(plainText)[0] ?? '';
}
