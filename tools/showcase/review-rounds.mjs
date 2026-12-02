import { readBoldLead, splitSentences, toPlainText } from './markdown-text.mjs';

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
  unanswered: 'unanswered',
};
export const REVIEW_ROUNDS_AT_MOST = 3;

const REVIEW_ROUND_HEADING = /^\s*## Review round (\d+)\b/;
const ROUND_ADDRESSED_HEADING = /^\s*## Round (\d+) addressed\b/;
const NITS_ADDRESSED_HEADING = /^\s*## Nits addressed\b/;
const NUMBERED_ITEM = /^(\d+)\. +(.*)$/;
const INLINE_RATING = /^\*\*(blocking|important|nit)\*\*:?\s*/i;
const RATING_LABEL =
  /^(?:#{2,6} +(blocking|important|nits?)|\*\*(blocking|important|nits?)\*\*:?)$/i;
const ANSWER_LEAD =
  /^(\*\*)?(?:(?:blocking|important|nit),\s*)?(partly fixed|fixed|declined|left)\b[^*.\n]*\.?\1\s*/i;
const ITEM_LIST_END = /^(Count:|#{1,6} |\*\*[^*]+\*\*:?\s*$)/;
const FIX_REQUEST = /\*\*Fix:\*\*/;
const CODE_SPAN = /`[^`]*`/g;
const PARENTHESES = /\([^)]*\)/g;
const LOCATION_LOOKING_CODE = /`([^`\s]*[/.][^`\s]*)`/;
const LOCATION_SENTENCE_WORDS_AT_MOST = 3;
const OUTCOMES_BY_ANSWER_WORD = {
  fixed: OUTCOMES.fixed,
  'partly fixed': OUTCOMES.partlyFixed,
  declined: OUTCOMES.declined,
  left: OUTCOMES.declined,
};
const RATINGS_BY_LABEL = {
  blocking: RATINGS.blocking,
  important: RATINGS.important,
  nit: RATINGS.nit,
  nits: RATINGS.nit,
};

export function isReviewRound(commentBody) {
  return REVIEW_ROUND_HEADING.test(commentBody ?? '');
}

export function isRoundAddressed(commentBody) {
  return ROUND_ADDRESSED_HEADING.test(commentBody ?? '');
}

export function isNitsAddressed(commentBody) {
  return NITS_ADDRESSED_HEADING.test(commentBody ?? '');
}

export function readReviewRounds(comments) {
  return comments
    .filter((comment) => isReviewRound(comment.body))
    .map((comment) => ({
      round: readRoundNumber(comment.body),
      findings: parseFindings(comment.body),
    }));
}

function readRoundNumber(commentBody) {
  return Number(REVIEW_ROUND_HEADING.exec(commentBody)[1]);
}

// A review either rates each item inline or lists items under a Blocking, Important or Nit heading.
export function parseFindings(commentBody) {
  return readNumberedItems(commentBody).flatMap(
    ({ number, text, labelRating }) => {
      const inlineRating = INLINE_RATING.exec(text)?.[1]?.toLowerCase();
      const rating = inlineRating ?? labelRating;
      if (!rating) return [];
      return [{ number, rating, text: text.replace(INLINE_RATING, '') }];
    },
  );
}

export function parseAnswers(commentBody) {
  return readNumberedItems(commentBody).flatMap(({ number, text }) => {
    const answer = ANSWER_LEAD.exec(text);
    if (!answer) return [];
    return [
      {
        number,
        outcome: OUTCOMES_BY_ANSWER_WORD[answer[2].toLowerCase()],
        text: text.replace(ANSWER_LEAD, ''),
      },
    ];
  });
}

function readNumberedItems(commentBody) {
  const items = [];
  let labelRating = null;
  for (const line of (commentBody ?? '').split('\n')) {
    const numbered = NUMBERED_ITEM.exec(line);
    if (numbered) {
      items.push({
        number: Number(numbered[1]),
        text: numbered[2],
        labelRating,
      });
    } else if (ITEM_LIST_END.test(line)) {
      labelRating = readRatingLabel(line);
      if (items.length > 0) items.at(-1).hasEnded = true;
    } else if (items.length > 0 && !items.at(-1).hasEnded) {
      items.at(-1).text += `\n${line}`;
    }
  }
  return items.map((item) => ({
    number: item.number,
    text: item.text.trim(),
    labelRating: item.labelRating,
  }));
}

function readRatingLabel(line) {
  const label = RATING_LABEL.exec(line.trim());
  const word = (label?.[1] ?? label?.[2])?.toLowerCase();
  return RATINGS_BY_LABEL[word] ?? null;
}

export function describeReviewState(comments) {
  const loopComments = comments.filter(isReviewLoopComment);
  const lastRoundIndex = loopComments.findLastIndex((comment) =>
    isReviewRound(comment.body),
  );
  if (lastRoundIndex === -1) {
    return {
      hasEnded: false,
      reason: 'there is no "Review round" comment yet',
    };
  }
  const lastRound = loopComments[lastRoundIndex].body;
  const round = readRoundNumber(lastRound);
  const openFindings = parseFindings(lastRound).filter(isHardening);
  const laterAnswers = loopComments.slice(lastRoundIndex + 1);
  if (openFindings.length === 0) {
    return {
      hasEnded: true,
      reason: `review round ${round} found nothing blocking or important`,
    };
  }
  if (laterAnswers.some((comment) => isNitsAddressed(comment.body))) {
    return {
      hasEnded: true,
      reason: `a "Nits addressed" comment answers review round ${round}`,
    };
  }
  if (isLastAllowedRoundAnswered(round, laterAnswers)) {
    return {
      hasEnded: true,
      reason: `"Round ${round} addressed" answers the last round the loop allows`,
    };
  }
  return {
    hasEnded: false,
    reason: `review round ${round} has ${openFindings.length} blocking or important findings, and no later round or "Nits addressed"`,
  };
}

function isReviewLoopComment(comment) {
  return (
    isReviewRound(comment.body) ||
    isRoundAddressed(comment.body) ||
    isNitsAddressed(comment.body)
  );
}

function isLastAllowedRoundAnswered(round, laterAnswers) {
  if (round < REVIEW_ROUNDS_AT_MOST) return false;
  return laterAnswers.some(
    (comment) =>
      Number(ROUND_ADDRESSED_HEADING.exec(comment.body)?.[1]) === round,
  );
}

export function listHardeningFindings(comments) {
  const answersByRound = readAnswersByRound(comments);
  return readReviewRounds(comments).flatMap(({ round, findings }) =>
    findings.filter(isHardening).map((finding) => {
      const answer = answersByRound.get(round)?.get(finding.number);
      return {
        round,
        number: finding.number,
        rating: finding.rating,
        location: findLocation(finding.text),
        problem: describeProblem(finding.text),
        outcome: answer?.outcome ?? OUTCOMES.unanswered,
        fix: answer ? readFirstPlainSentence(answer.text) : null,
      };
    }),
  );
}

function isHardening(finding) {
  return HARDENING_RATINGS.includes(finding.rating);
}

function readAnswersByRound(comments) {
  const answersByRound = new Map();
  for (const comment of comments) {
    const heading = ROUND_ADDRESSED_HEADING.exec(comment.body ?? '');
    if (!heading) continue;
    const answers = parseAnswers(comment.body);
    answersByRound.set(
      Number(heading[1]),
      new Map(answers.map((answer) => [answer.number, answer])),
    );
  }
  return answersByRound;
}

function findLocation(findingText) {
  return LOCATION_LOOKING_CODE.exec(findingText)?.[1] ?? null;
}

// A finding opens with a bold summary, or with where it is and then what is wrong; the slide wants the what.
function describeProblem(findingText) {
  const summary = readBoldLead(findingText);
  if (summary) return readFirstPlainSentence(summary);
  const [problemText] = findingText.split(FIX_REQUEST);
  const sentences = splitSentences(problemText.split('\n')[0]);
  const problem =
    sentences.find((sentence) => !isOnlyLocation(sentence)) ?? sentences[0];
  return toPlainText(problem ?? '');
}

function isOnlyLocation(sentence) {
  const withoutCode = sentence.replace(CODE_SPAN, '').replace(PARENTHESES, '');
  const words = toPlainText(withoutCode)
    .split(' ')
    .filter((word) => /[a-z]/i.test(word));
  return words.length <= LOCATION_SENTENCE_WORDS_AT_MOST;
}

function readFirstPlainSentence(markdown) {
  const plain = toPlainText(markdown.replace(/^\s*[-*] +/gm, ''));
  return splitSentences(plain)[0] ?? '';
}
