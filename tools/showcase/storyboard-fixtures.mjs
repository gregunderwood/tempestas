import {
  buildManifestItems,
  buildPlayerEntry,
  renderWalkthroughComment,
} from './walkthrough-media.mjs';
import { buildChapters } from './walkthrough-timeline.mjs';
import {
  buildSession,
  buildTerminalManifestItem,
  renderTerminalComment,
} from './terminal-session.mjs';

export const HEAD = 'abc1234def5678abc1234def5678abc1234def56';
export const OLD_COMMIT = '0ld0000';
export const MEDIA = 'https://media.example/pr/270/abc1234-20261202T070000Z';
export const OLD_MEDIA =
  'https://media.example/pr/270/0ld0000-20261201T070000Z';

export const PLAN = {
  version: 1,
  issue: 244,
  audience: 'developers and product owners',
  noShowcase: false,
  story: {
    before:
      'A node can only be configured by calling the API by hand, and nothing asks what each load does while it is cut off.',
    change:
      'The node’s page gains a Configuration card: the operator chooses each cut-off level and confirms what a send claims.',
    why: 'Choosing a failsafe level is a safety act.',
  },
  evidence: [
    {
      id: 'configuration-card',
      kind: 'screenshots',
      proves: 'The node page shows each line with its cut-off level.',
      setup: '',
      capture: 'pre-review',
      details: {
        pages: ['nodes/sim-pi'],
        mode: 'before-after',
        history: false,
      },
    },
    {
      id: 'send-walkthrough',
      kind: 'walkthrough',
      proves: 'An operator confirms a send and watches the node go up to date.',
      setup: '',
      capture: 'pre-review',
      details: {
        script: 'apps/web-e2e/src/walkthroughs/node-configuration.walk.ts',
      },
    },
    {
      id: 'send-events',
      kind: 'event-timeline',
      proves: 'node:state carries the send to its outcome.',
      setup: '',
      capture: 'pre-review',
      details: {},
    },
    {
      id: 'configuration-api',
      kind: 'api-examples',
      proves:
        'The API accepts exactly what the card showed, and refuses anything else.',
      setup: '',
      capture: 'pre-review',
      details: { requests: [] },
    },
    {
      id: 'refused-send-proof',
      kind: 'red-green',
      proves: 'The refusal spec fails before the fix.',
      setup: '',
      capture: 'pre-review',
      details: { specs: ['apps/server/src/app/nodes/refusal.spec.ts'] },
    },
    {
      id: 'nothing-sent-unseen',
      kind: 'safety',
      proves: 'A send claims only the lines the operator saw.',
      setup: '',
      capture: 'pre-review',
      details: {
        invariant: 'No relay line is claimed unless the operator saw it.',
        provenBy: ['node-configurations.service.spec.ts', 'taldain bench run'],
      },
    },
  ],
  buildObligations: [],
};

export const WALKTHROUGH_NAME = 'node-configuration';

// Built by the walkthrough recorder's own functions, so the fixture has exactly the shape it writes.
export const CHAPTERS = buildChapters(
  [
    {
      title: 'Choose the cut-off level',
      description: 'Pick what each load does.',
      atMilliseconds: 0,
    },
    {
      title: 'Send and wait',
      description: 'The node answers in 18 s.',
      atMilliseconds: 40_000,
    },
  ],
  [],
);

const PLAYER_ENTRY = buildPlayerEntry(
  {
    name: WALKTHROUGH_NAME,
    title: 'Configuring a node from its page',
    durationSeconds: 70,
  },
  CHAPTERS,
  CHAPTERS.length + 1,
);

const PLAYER_DATA = {
  pullRequest: 270,
  commit: HEAD,
  kind: 'walkthrough',
  videos: [PLAYER_ENTRY],
};

export const WALKTHROUGH_ITEM = buildManifestItems(
  PLAYER_DATA,
  MEDIA,
  '<!-- showcase-walkthrough -->',
  '2026-12-02T07:00:00Z',
)[0];

export const WALKTHROUGH_COMMENT = renderWalkthroughComment(
  PLAYER_DATA,
  MEDIA,
  '<!-- showcase-walkthrough -->',
);

export const API_ITEM = {
  id: 'configuration-api',
  kind: 'api-examples',
  commit: OLD_COMMIT,
  capturedAt: '2026-12-01T07:00:00Z',
  commentMarker: '<!-- showcase-api-examples -->',
  files: { data: `${OLD_MEDIA}/api.json` },
  summary: '',
};

export const API_CAPTURE = {
  pullRequest: 270,
  base: 'base0000000',
  head: OLD_COMMIT,
  capturedAt: '2026-12-01T07:00:00Z',
  items: [
    {
      id: 'configuration-api',
      proves:
        'The API accepts exactly what the card showed, and refuses anything else.',
      requests: [
        {
          name: 'Send what the card showed',
          method: 'POST',
          path: '/api/nodes/{sim-pi}/configuration',
          expectStatus: 202,
          before: { status: 404, errorCode: 'NOT_FOUND' },
          after: { status: 202, errorCode: null },
        },
        {
          name: 'Send something else',
          method: 'POST',
          path: '/api/nodes/{sim-pi}/configuration',
          expectStatus: 409,
          before: { status: 404, errorCode: 'NOT_FOUND' },
          after: { status: 400, errorCode: null },
        },
      ],
    },
  ],
};

export const RED_GREEN_ITEM = {
  id: 'refused-send-proof',
  kind: 'red-green',
  commit: HEAD.slice(0, 7),
  capturedAt: '2026-12-02T07:00:00Z',
  commentMarker: '<!-- showcase-red-green -->',
  files: { data: `${MEDIA}/red-green.json` },
  summary: '',
};

export const RED_GREEN_PROOF = {
  base: 'base0000000',
  head: HEAD,
  items: [
    {
      id: 'refused-send-proof',
      proves: 'The refusal spec fails before the fix.',
      specs: [
        {
          spec: 'apps/server/src/app/nodes/refusal.spec.ts',
          verdict: 'proven',
          base: {
            loadError: null,
            tests: [
              { name: 'refuses', status: 'failed', failure: 'expected 409' },
              { name: 'accepts', status: 'passed', failure: null },
            ],
          },
          head: {
            loadError: null,
            tests: [
              { name: 'refuses', status: 'passed', failure: null },
              { name: 'accepts', status: 'passed', failure: null },
            ],
          },
        },
      ],
    },
  ],
};

export const SCREENSHOTS_COMMENT = `<!-- pr-screenshots -->
## Screenshots

Before is the base, \`base000\`; after is this PR, \`${HEAD.slice(0, 7)}\`. Taken by \`tools/pr-screenshots.sh\`.

### \`/nodes/sim-pi\`

| | Before | After |
| --- | --- | --- |
| Desktop, 1280 px | <img src="${MEDIA}/nodes-sim-pi-desktop-before.png" width="400"> | <img src="${MEDIA}/nodes-sim-pi-desktop-after.png" width="400"> |
| Phone, 390 px | <img src="${MEDIA}/nodes-sim-pi-phone-before.png" width="180"> | <img src="${MEDIA}/nodes-sim-pi-phone-after.png" width="180"> |
`;

export const REVIEW_COMMENT = `## Review round 1

### Findings

1. **important**: \`apps/web/src/app/node-card.ts:40\`. The card shows a stale revision after a send. **Fix:** refresh it.

Count: 0 blocking, 1 important.`;

export const ADDRESSED_COMMENT = `## Round 1 addressed

1. **Important, fixed.** The card now reads the revision from the node's state.`;

export function buildCommentsAnsweredAs(answerLead) {
  const answer = ADDRESSED_COMMENT.replace('**Important, fixed.**', answerLead);
  return buildInputs().comments.map((comment) =>
    comment.body === ADDRESSED_COMMENT ? { ...comment, body: answer } : comment,
  );
}

export const PULL_REQUEST_BODY = `Closes #244.

Nodes were configured by hand.

## What changed

- **A card.**

## Verified locally

- **Gate:** \`nx run-many\` passes for all 8 projects.
- **Bench run on taldain:** Stopped the agent and watched each line fall.
  - sub detail
- **a failing test name**: not a check of its own

## After merge

- Deploy to elantris.
- Run the bench test on taldain again.
`;

export const GATE = {
  name: 'gate',
  commit: HEAD,
  conclusion: 'success',
  url: 'https://github.com/owner/repo/actions/runs/1/job/2',
};

export function buildInputs(overrides = {}) {
  return {
    pullRequest: {
      number: 270,
      title: 'feat(web): configure a node from its page',
      body: PULL_REQUEST_BODY,
      headSha: HEAD,
      url: 'https://github.com/owner/repo/pull/270',
    },
    plan: PLAN,
    evidence: [],
    evidenceData: {
      [WALKTHROUGH_ITEM.files.chapters]: CHAPTERS,
      [API_ITEM.files.data]: API_CAPTURE,
      [RED_GREEN_ITEM.files.data]: RED_GREEN_PROOF,
    },
    comments: [
      { id: 1, body: SCREENSHOTS_COMMENT },
      { id: 2, body: REVIEW_COMMENT },
      { id: 3, body: ADDRESSED_COMMENT },
      { id: 4, body: '## Nits addressed\n\nNone.' },
    ],
    gate: GATE,
    builtAt: '2026-12-02T08:00:00Z',
    ...overrides,
  };
}

export const TERMINAL_PLAN_ITEM = {
  id: 'agent-update',
  kind: 'terminal',
  proves: 'The agent updates itself and says which version it now runs.',
  setup: '',
  capture: 'pre-review',
  details: {},
};

// Built by the terminal recorder's own functions, so the fixture has exactly the shape it writes.
export const TERMINAL_SESSION = buildSession({
  id: TERMINAL_PLAN_ITEM.id,
  commandWords: ['tools/agent-update.sh', '--dry-run'],
  recording: {
    events: [{ seconds: 0.5, type: 'o', text: 'now 1.3.0\r\n' }],
    exitCode: 0,
  },
  environment: {},
  startedAt: '2026-12-02T07:00:00Z',
});

export const TERMINAL_ITEM = buildTerminalManifestItem({
  session: TERMINAL_SESSION,
  commit: HEAD.slice(0, 7),
  capturedAt: '2026-12-02T07:00:00Z',
  mediaUrl: MEDIA,
});

export const TERMINAL_COMMENT = renderTerminalComment({
  session: TERMINAL_SESSION,
  planItem: TERMINAL_PLAN_ITEM,
  commit: HEAD.slice(0, 7),
  mediaUrl: MEDIA,
});
