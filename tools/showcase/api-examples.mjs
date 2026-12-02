export const API_EXAMPLES_MARKER = '<!-- showcase-api-examples -->';
export const REDACTED = '[redacted]';
export const API_EXAMPLES_KIND = 'api-examples';
export const CURL_BASE_URL = 'http://localhost:7000';

// The same names the site-snapshot check refuses, in apps/server/src/site-snapshot/snapshot-tables.ts, plus keys and authorization.
const SECRET_LOOKING_NAME =
  /token|passw|secret|credential|enrol|api_?key|private_?key|salt|hash|otp|pin_code|authori[sz]ation|key$/i;
const BEARER_OR_JWT = /^(Bearer\s+\S+|eyJ[\w-]+\.[\w-]+\.[\w-]+)$/;
const CREDENTIALS_IN_URL = /(\/\/[^\s/:@]+:)[^\s/@]+@/g;
const API_ERROR_CODE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;
const BRACED_SEGMENT = /^\{([^}]+)\}$/;
const LINES_SHOWN_OPEN = 12;
const LINES_SHOWN_AT_MOST = 80;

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
  return SECRET_LOOKING_NAME.test(name);
}

function redactSecretLookingText(text) {
  if (BEARER_OR_JWT.test(text)) return REDACTED;
  return text.replace(CREDENTIALS_IN_URL, `$1${REDACTED}@`);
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

// A braced value is the id of the entity with that slug, name or id in the collection before it, or else the text itself.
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
  const parts = [`curl -s -X ${method} ${CURL_BASE_URL}${resolvedPath}`];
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
  const lines = [
    API_EXAMPLES_MARKER,
    '## API examples',
    '',
    `Before is the merge-base, \`${shortCommit(capture.base)}\`; after is this PR, \`${shortCommit(capture.head)}\`. Each side ran on its own server with the fake hardware driver and simulated nodes, by \`tools/showcase/api-capture.sh\`. Secrets are redacted.${dataUrl ? ` Every request and response in full: [api.json](${dataUrl}).` : ''}`,
  ];
  for (const item of capture.items) {
    lines.push('', ...renderItem(item, capture));
  }
  return lines.join('\n') + '\n';
}

function renderItem(item, capture) {
  return [
    `### \`${item.id}\``,
    '',
    item.proves,
    ...item.requests.flatMap((request) => [
      '',
      ...renderRequest(request, capture),
    ]),
  ];
}

function renderRequest(request, capture) {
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
    ...renderResponses(request),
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
