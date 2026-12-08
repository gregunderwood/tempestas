export const API_EXAMPLES_MARKER = '<!-- showcase-api-examples -->';
export const REDACTED = '[redacted]';
export const API_EXAMPLES_KIND = 'api-examples';
export const CURL_BASE_URL = 'http://localhost:7000';

// The site snapshot's secret names (apps/server/src/site-snapshot/snapshot-tables.ts) as whole words, since API fields are camelCase.
const SECRET_WORDS = new Set([
  'token',
  'tokens',
  'password',
  'passwords',
  'passwd',
  'passphrase',
  'secret',
  'secrets',
  'credential',
  'credentials',
  'salt',
  'hash',
  'otp',
  'apikey',
  'authorization',
  'authorisation',
]);
const SECRET_WORD_PAIRS = new Set([
  'api key',
  'private key',
  'access key',
  'pin code',
  'enrolment code',
  'enrollment code',
]);
const CAMEL_CASE_BOUNDARY = /([a-z0-9])([A-Z])/g;
const ACRONYM_BOUNDARY = /([A-Z]+)([A-Z][a-z])/g;
const WORD_SEPARATOR = /[^a-z0-9]+/;
export const BEARER_OR_JWT = /Bearer\s+\S+|eyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const QUERY_START = '?';
export const CREDENTIALS_IN_URL = /(\/\/[^\s/:@]+:)[^\s/@]+@/g;
const API_ERROR_CODE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;
const BRACED_SEGMENT = /^\{([^}]+)\}$/;
const LINES_SHOWN_OPEN = 12;
const LINES_SHOWN_AT_MOST = 80;
// GitHub refuses a comment body over 65,536 characters; this leaves room for the marker and links.
export const COMMENT_LENGTH_AT_MOST = 60_000;
const RESPONSES_LEFT_OUT =
  "The responses are left out here to keep this comment under GitHub's size limit. They are in api.json.";

export function redactSecrets(value) {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [
        name,
        isSecretLookingName(name) && entry !== null
          ? REDACTED
          : redactSecrets(entry),
      ]),
    );
  }
  if (typeof value === 'string') return redactSecretLookingText(value);
  return value;
}

export function isSecretLookingName(name) {
  const words = splitIntoWords(name);
  const wordPairs = words
    .slice(1)
    .map((word, position) => `${words[position]} ${word}`);
  return (
    words.some((word) => SECRET_WORDS.has(word)) ||
    wordPairs.some((wordPair) => SECRET_WORD_PAIRS.has(wordPair))
  );
}

function splitIntoWords(name) {
  return name
    .replace(ACRONYM_BOUNDARY, '$1 $2')
    .replace(CAMEL_CASE_BOUNDARY, '$1 $2')
    .toLowerCase()
    .split(WORD_SEPARATOR)
    .filter((word) => word !== '');
}

export function redactPath(path) {
  const queryStart = path.indexOf(QUERY_START);
  const pathname = queryStart === -1 ? path : path.slice(0, queryStart);
  const redactedPathname = pathname
    .split('/')
    .map(redactSecretLookingText)
    .join('/');
  if (queryStart === -1) return redactedPathname;
  const query = path.slice(queryStart + QUERY_START.length);
  return `${redactedPathname}?${query.split('&').map(redactQueryParameter).join('&')}`;
}

function redactQueryParameter(parameter) {
  const [name, ...valueParts] = parameter.split('=');
  if (valueParts.length === 0) return parameter;
  const value = valueParts.join('=');
  return isSecretLookingName(name)
    ? `${name}=${REDACTED}`
    : `${name}=${redactSecretLookingText(value)}`;
}

function redactSecretLookingText(text) {
  return text
    .replace(BEARER_OR_JWT, REDACTED)
    .replace(CREDENTIALS_IN_URL, `$1${REDACTED}@`);
}

export function listBracedLookups(path) {
  const segments = path.split('/');
  return segments.flatMap((segment, position) => {
    const braced = BRACED_SEGMENT.exec(segment);
    return braced
      ? [{ collection: segments[position - 1], text: braced[1] }]
      : [];
  });
}

export function resolvePathBraces(path, collectionsByName) {
  const segments = path.split('/');
  return segments
    .map((segment, position) => {
      const braced = BRACED_SEGMENT.exec(segment);
      if (!braced) return segment;
      const entities = collectionsByName[segments[position - 1]] ?? [];
      return findEntityId(entities, braced[1]) ?? braced[1];
    })
    .join('/');
}

function findEntityId(entities, text) {
  const entity = entities.find(
    (candidate) =>
      candidate?.slug === text ||
      candidate?.name === text ||
      candidate?.id === text,
  );
  return entity?.id ?? null;
}

export function pickApiErrorCode(responseBody) {
  const code = isPlainObject(responseBody) ? responseBody.code : undefined;
  return typeof code === 'string' && API_ERROR_CODE.test(code) ? code : null;
}

export function buildCurlLine(method, resolvedPath, body) {
  const parts = [
    `curl -s -X ${method} ${CURL_BASE_URL}${redactPath(resolvedPath)}`,
  ];
  if (body !== undefined) {
    parts.push(
      "-H 'Content-Type: application/json'",
      `-d '${JSON.stringify(redactSecrets(body)).replaceAll("'", "'\\''")}'`,
    );
  }
  return parts.join(' ');
}

export function combineSides(items, beforeSide, afterSide) {
  return items.map((item, itemPosition) => ({
    id: item.id,
    proves: item.proves,
    requests: item.requests.map((request, requestPosition) => ({
      name: request.name,
      method: request.method,
      path: request.path,
      body:
        request.body === undefined ? undefined : redactSecrets(request.body),
      expectStatus: request.expectStatus,
      before: beforeSide[itemPosition][requestPosition],
      after: afterSide[itemPosition][requestPosition],
    })),
  }));
}

export function isAsExpected(request) {
  return request.after.status === request.expectStatus;
}

export function summarizeApiItem(item) {
  const outcomes = item.requests.map(
    (request) =>
      `${request.method} ${request.path} ${describeStatus(request.before)} → ${describeStatus(request.after)}`,
  );
  const unexpected = item.requests.filter((request) => !isAsExpected(request));
  const warning =
    unexpected.length === 0
      ? ''
      : `; ${unexpected.length} not as the plan expected`;
  return `${outcomes.join('; ')}${warning}`;
}

export function buildApiManifestItems(capture, dataUrl) {
  return capture.items.map((item) => ({
    id: item.id,
    kind: API_EXAMPLES_KIND,
    commit: capture.head,
    capturedAt: capture.capturedAt,
    commentMarker: API_EXAMPLES_MARKER,
    files: dataUrl ? { data: dataUrl } : {},
    summary: summarizeApiItem(item),
  }));
}

function describeStatus(exchange) {
  return exchange.errorCode
    ? `${exchange.status} ${exchange.errorCode}`
    : String(exchange.status);
}

export function renderApiExamplesComment(capture, { dataUrl } = {}) {
  const comment = renderComment(capture, dataUrl, true);
  if (comment.length <= COMMENT_LENGTH_AT_MOST) return comment;
  return renderComment(capture, dataUrl, false);
}

function renderComment(capture, dataUrl, shouldShowResponses) {
  const lines = [
    API_EXAMPLES_MARKER,
    '## API examples',
    '',
    `Before is the merge-base, \`${shortCommit(capture.base)}\`; after is this PR, \`${shortCommit(capture.head)}\`. Each side ran on its own server with the fake hardware driver and simulated nodes, by \`tools/showcase/api-capture.sh\`. Secrets are redacted.${dataUrl ? ` Every request and response in full: [api.json](${dataUrl}).` : ''}`,
  ];
  for (const item of capture.items) {
    lines.push('', ...renderItem(item, capture, shouldShowResponses));
  }
  return lines.join('\n') + '\n';
}

function renderItem(item, capture, shouldShowResponses) {
  return [
    `### \`${item.id}\``,
    '',
    item.proves,
    ...item.requests.flatMap((request) => [
      '',
      ...renderRequest(request, capture, shouldShowResponses),
    ]),
  ];
}

function renderRequest(request, capture, shouldShowResponses) {
  const expectation = isAsExpected(request)
    ? `expected ${request.expectStatus}`
    : `**expected ${request.expectStatus}, got ${request.after.status}**`;
  return [
    `#### ${request.name}`,
    '',
    `\`${request.method} ${request.path}\`, ${expectation}`,
    '',
    `| | Before, \`${shortCommit(capture.base)}\` | After, \`${shortCommit(capture.head)}\` |`,
    '| --- | --- | --- |',
    `| Status | ${request.before.status} | ${request.after.status} |`,
    `| \`ApiErrorCode\` | ${formatCode(request.before.errorCode)} | ${formatCode(request.after.errorCode)} |`,
    '',
    '```bash',
    request.after.curl,
    '```',
    '',
    ...(shouldShowResponses ? renderResponses(request) : [RESPONSES_LEFT_OUT]),
  ];
}

function renderResponses(request) {
  const beforeText = formatResponse(request.before.response);
  const afterText = formatResponse(request.after.response);
  if (beforeText === afterText) {
    return renderResponse('The same response before and after', afterText);
  }
  return [
    ...renderResponse(`Before: ${request.before.status}`, beforeText),
    '',
    ...renderResponse(`After: ${request.after.status}`, afterText),
  ];
}

function renderResponse(title, text) {
  const shownText = limitLines(text);
  const block = ['```json', shownText, '```'];
  if (countLines(text) <= LINES_SHOWN_OPEN) {
    return [`${title}:`, '', ...block];
  }
  return [
    `<details><summary>${title}</summary>`,
    '',
    ...block,
    '',
    '</details>',
  ];
}

function formatResponse(response) {
  return typeof response === 'string'
    ? response
    : JSON.stringify(response, null, 2);
}

function limitLines(text) {
  const lines = text.split('\n');
  if (lines.length <= LINES_SHOWN_AT_MOST) return text;
  const hiddenCount = lines.length - LINES_SHOWN_AT_MOST;
  return [
    ...lines.slice(0, LINES_SHOWN_AT_MOST),
    `… ${hiddenCount} more lines in api.json`,
  ].join('\n');
}

function countLines(text) {
  return text.split('\n').length;
}

function formatCode(code) {
  return code ? `\`${code}\`` : 'none';
}

function shortCommit(commit) {
  return commit.slice(0, 7);
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
