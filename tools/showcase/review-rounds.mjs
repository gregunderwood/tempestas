import { splitSentences, toPlainText } from './markdown-text.mjs';

export const RATINGS = {
  blocking: 'blocking',
  important: 'important',
  nit: 'nit',
};
export const HARDENING_RATINGS = [RATINGS.blocking, RATINGS.important];
export const OUTCOMES = {
  fixed: 'fixed',
  declined: 'declined',
  unanswered: 'unanswered',
};

const REVIEW_ROUND_HEADING = /^\s*## Review round (\d+)\b/;
const ROUND_ADDRESSED_HEADING = /^\s*## Round (\d+) addressed\b/;
const NITS_ADDRESSED_HEADING = /^\s*## Nits addressed\b/;
const NUMBERED_ITEM = /^(\d+)\. +(.*)$/;
const RATED_FINDING = /^\*\*(blocking|important|nit)\*\*:?\s*/i;
const ANSWER_LEAD = /^\*\*[^,*]+,\s*([a-z]+)[^*]*\*\*\s*/i;
const ITEM_LIST_END = /^(Count:|#{1,6} )/;
const FIX_REQUEST = /\*\*Fix:\*\*/;
const CODE_SPAN = /`[^`]*`/g;
const PARENTHESES = /\([^)]*\)/g;
const LOCATION_LOOKING_CODE = /`([^`\s]*[/.][^`\s]*)`/;
const LOCATION_SENTENCE_WORDS_AT_MOST = 3;
const DECLINED_WORDS = ['declined', 'left'];

export function isReviewRound(commentBody) {
  return REVIEW_ROUND_HEADING.test(commentBody ?? '');
}

export function isNitsAddressed(commentBody) {
  return NITS_ADDRESSED_HEADING.test(commentBody ?? '');
}

export function readReviewRounds(comments) {
  return comments
    .filter((comment) => isReviewRound(comment.body))
    .map((comment) => ({
      round: Number(REVIEW_ROUND_HEADING.exec(comment.body)[1]),
      findings: parseFindings(comment.body),
    }));
}

export function parseFindings(commentBody) {
  return readNumberedItems(commentBody).flatMap(({ number, text }) => {
    const rating = RATED_FINDING.exec(text)?.[1]?.toLowerCase();
    if (!rating) return [];
    return [{ number, rating, text: text.replace(RATED_FINDING, '') }];
  });
}

export function parseAnswers(commentBody) {
  return readNumberedItems(commentBody).flatMap(({ number, text }) => {
    const answer = ANSWER_LEAD.exec(text);
    if (!answer) return [];
    return [
      {
        number,
        outcome: DECLINED_WORDS.includes(answer[1].toLowerCase())
          ? OUTCOMES.declined
          : OUTCOMES.fixed,
        text: text.replace(ANSWER_LEAD, ''),
      },
    ];
  });
}

function readNumberedItems(commentBody) {
  const items = [];
  for (const line of (commentBody ?? '').split('\n')) {
    const numbered = NUMBERED_ITEM.exec(line);
    if (numbered) {
      items.push({ number: Number(numbered[1]), text: numbered[2] });
    } else if (ITEM_LIST_END.test(line)) {
      if (items.length > 0) items.at(-1).hasEnded = true;
    } else if (items.length > 0 && !items.at(-1).hasEnded) {
      items.at(-1).text += `\n${line}`;
    }
  }
  return items.map(({ number, text }) => ({ number, text: text.trim() }));
}

export function describeReviewState(comments) {
  const rounds = readReviewRounds(comments);
  if (comments.some((comment) => isNitsAddressed(comment.body))) {
    return { hasEnded: true, reason: 'a "Nits addressed" comment ends it' };
  }
  if (rounds.length === 0) {
    return {
      hasEnded: false,
      reason: 'there is no "Review round" comment yet',
    };
  }
  const lastRound = rounds.at(-1);
  const openFindings = lastRound.findings.filter(isHardening);
  if (openFindings.length === 0) {
    return {
      hasEnded: true,
      reason: `review round ${lastRound.round} found nothing blocking or important`,
    };
  }
  return {
    hasEnded: false,
    reason: `review round ${lastRound.round} has ${openFindings.length} blocking or important findings, and no later round or "Nits addressed"`,
  };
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
        fix: answer ? firstPlainSentence(answer.text) : null,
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

// A finding usually opens with where it is, then says what is wrong; the slide wants the what.
function describeProblem(findingText) {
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

function firstPlainSentence(markdown) {
  const plain = toPlainText(markdown.replace(/^\s*[-*] +/gm, ''));
  return splitSentences(plain)[0] ?? '';
}
