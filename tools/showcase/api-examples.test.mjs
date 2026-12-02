import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  API_EXAMPLES_MARKER,
  COMMENT_LENGTH_AT_MOST,
  REDACTED,
  buildApiManifestItems,
  buildCurlLine,
  combineSides,
  listBracedLookups,
  pickApiErrorCode,
  isSecretLookingName,
  redactPath,
  redactSecrets,
  renderApiExamplesComment,
  resolvePathBraces,
} from './api-examples.mjs';

const BASE_COMMIT = 'aaaaaaa1111111';
const HEAD_COMMIT = 'bbbbbbb2222222';
const SIM_PI_ID = '05171b5d-2951-46c5-bf30-f00774cffa14';

function buildExchange(status, response, errorCode = null) {
  return {
    resolvedPath: `/api/nodes/${SIM_PI_ID}/configuration`,
    curl: `curl -s -X POST http://localhost:7000/api/nodes/${SIM_PI_ID}/configuration`,
    status,
    errorCode,
    response,
  };
}

function buildCapture(beforeExchange, afterExchange, expectStatus = 202) {
  const items = [
    {
      id: 'configuration-api',
      proves: 'The API takes a configuration.',
      requests: [
        {
          name: 'Send a configuration',
          method: 'POST',
          path: '/api/nodes/{sim-pi}/configuration',
          body: { lines: [] },
          expectStatus,
        },
      ],
    },
  ];
  return {
    pullRequest: 270,
    base: BASE_COMMIT,
    head: HEAD_COMMIT,
    capturedAt: '2026-12-02T06:00:00.000Z',
    items: combineSides(items, [[beforeExchange]], [[afterExchange]]),
  };
}

describe('resolving braces in a path', () => {
  const collectionsByName = {
    nodes: [
      { id: SIM_PI_ID, slug: 'sim-pi' },
      { id: 'esp-id', slug: 'sim-esp32' },
    ],
    devices: [{ id: 'burner-id', name: 'burner' }],
  };

  it('lists each braced value with the collection named before it', () => {
    assert.deepEqual(listBracedLookups('/api/nodes/{sim-pi}/configuration'), [
      { collection: 'nodes', text: 'sim-pi' },
    ]);
  });

  it('turns a node slug into the node id', () => {
    assert.equal(
      resolvePathBraces('/api/nodes/{sim-pi}/configuration', collectionsByName),
      `/api/nodes/${SIM_PI_ID}/configuration`,
    );
  });

  it('finds a device by its name', () => {
    assert.equal(
      resolvePathBraces('/api/devices/{burner}/on', collectionsByName),
      '/api/devices/burner-id/on',
    );
  });

  it('uses the text inside the braces when nothing matches', () => {
    assert.equal(
      resolvePathBraces('/api/nodes/{no-such-node}', collectionsByName),
      '/api/nodes/no-such-node',
    );
  });

  it('leaves a path without braces alone', () => {
    assert.equal(
      resolvePathBraces('/api/zones', collectionsByName),
      '/api/zones',
    );
  });
});

describe('redacting secrets', () => {
  it('masks a field whose name looks like a token, password or key', () => {
    assert.deepEqual(
      redactSecrets({
        writeToken: 'abc',
        brokerPassword: 'hunter2',
        apiKey: 'k-123',
        name: 'sim-pi',
      }),
      {
        writeToken: REDACTED,
        brokerPassword: REDACTED,
        apiKey: REDACTED,
        name: 'sim-pi',
      },
    );
  });

  it('masks inside nested objects and lists', () => {
    assert.deepEqual(
      redactSecrets({ nodes: [{ broker: { password: 'x' } }] }),
      {
        nodes: [{ broker: { password: REDACTED } }],
      },
    );
  });

  it('keeps a secret-named field that is null, since null hides nothing', () => {
    assert.deepEqual(redactSecrets({ enrolmentCode: null }), {
      enrolmentCode: null,
    });
  });

  it('masks a bearer token or a JWT wherever it appears', () => {
    assert.deepEqual(
      redactSecrets({
        header: 'Bearer abc.def',
        note: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl',
      }),
      { header: REDACTED, note: REDACTED },
    );
  });

  it('masks a JWT or bearer token inside a longer message', () => {
    assert.equal(
      redactSecrets(
        'invalid token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln, sent as Bearer abc123 twice',
      ),
      `invalid token ${REDACTED}, sent as ${REDACTED} twice`,
    );
  });

  it('masks the password in a URL but keeps the rest', () => {
    assert.equal(
      redactSecrets('mqtt://tempestas:s3cret@elantris:1883'),
      `mqtt://tempestas:${REDACTED}@elantris:1883`,
    );
  });

  it('keeps ids, slugs and timestamps', () => {
    const ordinary = {
      id: SIM_PI_ID,
      slug: 'sim-pi',
      lastSeenAt: '2026-12-02T06:42:10.593Z',
    };
    assert.deepEqual(redactSecrets(ordinary), ordinary);
  });
});

describe('telling a secret-looking name', () => {
  it('matches whole words in camelCase, snake_case and kebab-case', () => {
    for (const name of [
      'pinCode',
      'pin_code',
      'MQTTPassword',
      'JWTSecret',
      'enrolmentCode',
      'writeToken',
      'x-api-key',
      'client_secret',
      'Authorization',
    ]) {
      assert.equal(isSecretLookingName(name), true, name);
    }
  });

  it('leaves names that only contain a secret word inside another', () => {
    for (const name of [
      'rootPath',
      'footprint',
      'key',
      'pinKey',
      'enrolledAt',
      'tokenizer',
    ]) {
      assert.equal(isSecretLookingName(name), false, name);
    }
  });
});

describe('redacting a path', () => {
  it('masks a secret-named query parameter', () => {
    assert.equal(
      redactPath('/api/agent-releases/1.4.0?token=abc&arch=arm64'),
      `/api/agent-releases/1.4.0?token=${REDACTED}&arch=arm64`,
    );
  });

  it('masks a JWT in a path segment', () => {
    assert.equal(
      redactPath('/api/enrol/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln/accept'),
      `/api/enrol/${REDACTED}/accept`,
    );
  });

  it('keeps everything after a second question mark', () => {
    assert.equal(
      redactPath('/api/x?token=abc&next=/y?password=1'),
      `/api/x?token=${REDACTED}&next=/y?password=1`,
    );
  });

  it('leaves an ordinary path alone', () => {
    assert.equal(
      redactPath(`/api/nodes/${SIM_PI_ID}`),
      `/api/nodes/${SIM_PI_ID}`,
    );
  });

  it('is applied to the curl line', () => {
    assert.equal(
      buildCurlLine('GET', '/api/readings?apiKey=k-1', undefined),
      `curl -s -X GET http://localhost:7000/api/readings?apiKey=${REDACTED}`,
    );
  });
});

describe('picking the ApiErrorCode', () => {
  it('takes the code from an error body', () => {
    assert.equal(
      pickApiErrorCode({ code: 'PIN_NOT_AVAILABLE', message: 'Pin 5 is used' }),
      'PIN_NOT_AVAILABLE',
    );
  });

  it('finds none in a validation error without a code', () => {
    assert.equal(
      pickApiErrorCode({
        message: ['name should not be empty'],
        statusCode: 400,
      }),
      null,
    );
  });

  it('finds none in a list, a string or a lower-case code', () => {
    assert.equal(pickApiErrorCode([{ code: 'NOT_FOUND' }]), null);
    assert.equal(pickApiErrorCode('Not Found'), null);
    assert.equal(pickApiErrorCode({ code: 'scd4x' }), null);
  });
});

describe('the curl line', () => {
  it('has no body for a GET', () => {
    assert.equal(
      buildCurlLine('GET', '/api/nodes', undefined),
      'curl -s -X GET http://localhost:7000/api/nodes',
    );
  });

  it('sends a redacted JSON body, quoted for the shell', () => {
    assert.equal(
      buildCurlLine('POST', '/api/devices', {
        name: "Greg's heater",
        token: 'x',
      }),
      `curl -s -X POST http://localhost:7000/api/devices -H 'Content-Type: application/json' -d '{"name":"Greg'\\''s heater","token":"${REDACTED}"}'`,
    );
  });
});

describe('rendering the API examples comment', () => {
  it('starts with the marker and shows the status and code on each side', () => {
    const comment = renderApiExamplesComment(
      buildCapture(
        buildExchange(404, {
          message: 'Cannot POST /api/nodes/x/configuration',
        }),
        buildExchange(
          409,
          { code: 'CONFIGURATION_CHANGED', message: 'Changed' },
          'CONFIGURATION_CHANGED',
        ),
        409,
      ),
      { dataUrl: 'https://media.example/pr/270/api.json' },
    );
    assert.ok(comment.startsWith(API_EXAMPLES_MARKER));
    assert.match(comment, /\| Status \| 404 \| 409 \|/);
    assert.match(
      comment,
      /\| `ApiErrorCode` \| none \| `CONFIGURATION_CHANGED` \|/,
    );
    assert.match(
      comment,
      /`POST \/api\/nodes\/\{sim-pi\}\/configuration`, expected 409/,
    );
    assert.match(
      comment,
      /\[api\.json\]\(https:\/\/media\.example\/pr\/270\/api\.json\)/,
    );
    assert.match(comment, /Before: 404:/);
    assert.match(comment, /After: 409:/);
  });

  it('flags a status the plan did not expect', () => {
    const comment = renderApiExamplesComment(
      buildCapture(buildExchange(404, {}), buildExchange(500, {}), 202),
    );
    assert.match(comment, /\*\*expected 202, got 500\*\*/);
  });

  it('shows one response when both sides answer the same', () => {
    const response = { code: 'NOT_FOUND', message: 'Node "x" not found' };
    const comment = renderApiExamplesComment(
      buildCapture(
        buildExchange(404, response, 'NOT_FOUND'),
        buildExchange(404, response, 'NOT_FOUND'),
        404,
      ),
    );
    assert.match(comment, /The same response before and after/);
    assert.doesNotMatch(comment, /Before: 404/);
  });

  it('collapses a long response and cuts a very long one short', () => {
    const longResponse = [...Array(200).keys()].map((position) => ({
      position,
    }));
    const comment = renderApiExamplesComment(
      buildCapture(
        buildExchange(404, 'Not Found'),
        buildExchange(200, longResponse),
        200,
      ),
    );
    assert.match(comment, /<details><summary>After: 200<\/summary>/);
    assert.match(comment, /more lines in api\.json/);
  });
});

describe('a comment too long for GitHub', () => {
  it('leaves the responses to api.json', () => {
    const hugeResponse = 'x'.repeat(COMMENT_LENGTH_AT_MOST);
    const comment = renderApiExamplesComment(
      buildCapture(
        buildExchange(404, 'Not Found'),
        buildExchange(200, hugeResponse),
        200,
      ),
    );
    assert.ok(comment.length <= COMMENT_LENGTH_AT_MOST);
    assert.match(comment, /\| Status \| 404 \| 200 \|/);
    assert.match(
      comment,
      /left out here to keep this comment under GitHub's size limit/,
    );
  });
});

describe('the manifest items for API examples', () => {
  it('records each item at the head commit, with the data file and a summary', () => {
    const capture = buildCapture(
      buildExchange(404, {}),
      buildExchange(202, { revision: 3 }),
    );
    assert.deepEqual(
      buildApiManifestItems(capture, 'https://media.example/api.json'),
      [
        {
          id: 'configuration-api',
          kind: 'api-examples',
          commit: HEAD_COMMIT,
          capturedAt: '2026-12-02T06:00:00.000Z',
          commentMarker: API_EXAMPLES_MARKER,
          files: { data: 'https://media.example/api.json' },
          summary: 'POST /api/nodes/{sim-pi}/configuration 404 → 202',
        },
      ],
    );
  });
});
