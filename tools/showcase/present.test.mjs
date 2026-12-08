import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESENTATION_MARKER,
  describeGateProblem,
  describePresentPaths,
  describeHeadProblem,
  describeStoryboardProblem,
  findGateRun,
  mediaFileName,
  parseArguments,
  publishMarkedComment,
  renderPresentationComment,
} from './present.mjs';
import {
  SCREENSHOTS_ITEM_ID,
  combineEvidence,
  readEvidenceFromComments,
} from './evidence-comments.mjs';
import { buildStoryboard } from './storyboard.mjs';
import {
  API_ITEM,
  HEAD,
  MEDIA,
  SCREENSHOTS_COMMENT,
  buildInputs,
} from './storyboard-fixtures.mjs';

const API_COMMENT = `<!-- showcase-api-examples -->
## API examples

Before is the merge-base, \`19e41c7\`; after is this PR, \`a87b06c\`. Every request and response in full: [api.json](https://media.example/pr/268/a87b06c-1/api.json).

### \`api-examples-on-this-pr\`

Proves it.`;

const RED_GREEN_COMMENT = `<!-- showcase-red-green -->
## Red-green proof

It was then run at this PR's head, \`3820697\`. Every test's result: [red-green.json](https://media.example/pr/9/red-green.json).

### \`rules-fix\`
`;

describe('reading evidence back from the PR’s comments', () => {
  const items = readEvidenceFromComments([
    { body: 'unrelated' },
    { body: SCREENSHOTS_COMMENT },
    { body: API_COMMENT },
    { body: RED_GREEN_COMMENT },
  ]);

  it('reads the screenshots by page, form factor and side', () => {
    const screenshots = items.find((item) => item.id === SCREENSHOTS_ITEM_ID);
    assert.equal(screenshots.commit, HEAD.slice(0, 7));
    assert.deepEqual(Object.keys(screenshots.files), [
      'nodes-sim-pi-desktop-before',
      'nodes-sim-pi-desktop-after',
      'nodes-sim-pi-phone-before',
      'nodes-sim-pi-phone-after',
    ]);
  });

  it('reads the API examples and the red-green proof with their data and commit', () => {
    assert.deepEqual(
      items
        .filter((item) => item.kind !== 'screenshots')
        .map(({ id, kind, commit, files }) => ({ id, kind, commit, files })),
      [
        {
          id: 'api-examples-on-this-pr',
          kind: 'api-examples',
          commit: 'a87b06c',
          files: { data: 'https://media.example/pr/268/a87b06c-1/api.json' },
        },
        {
          id: 'rules-fix',
          kind: 'red-green',
          commit: '3820697',
          files: { data: 'https://media.example/pr/9/red-green.json' },
        },
      ],
    );
  });

  it('keeps every item by what it captures, so different ids all stay', () => {
    const combined = combineEvidence([API_ITEM], items, HEAD);
    assert.deepEqual(
      combined.map((item) => item.id),
      [
        'configuration-api',
        SCREENSHOTS_ITEM_ID,
        'api-examples-on-this-pr',
        'rules-fix',
      ],
    );
  });

  it('keeps the manifest’s copy of an item unless the comment’s is the one taken at head', () => {
    const atHead = { ...API_ITEM, commit: HEAD.slice(0, 7) };
    const commentCopy = { ...API_ITEM, commit: '0ld0000', files: {} };
    assert.equal(combineEvidence([atHead], [commentCopy], HEAD)[0], atHead);
    assert.equal(combineEvidence([commentCopy], [atHead], HEAD)[0], atHead);
  });
});

describe('checking the head', () => {
  const pushed = {
    pullRequestHead: HEAD,
    headBranch: '244-node-card',
    localBranchCommit: HEAD,
    currentBranch: '244-node-card',
    hasUncommittedChanges: false,
  };

  it('accepts a pushed, clean head', () => {
    assert.equal(describeHeadProblem(pushed), null);
  });

  it('accepts a checkout of another branch, or none of the PR’s', () => {
    assert.equal(
      describeHeadProblem({
        ...pushed,
        localBranchCommit: null,
        currentBranch: 'main',
        hasUncommittedChanges: true,
      }),
      null,
    );
  });

  it('refuses a local branch the PR does not have', () => {
    assert.match(
      describeHeadProblem({ ...pushed, localBranchCommit: 'f00f00f00f' }),
      /local branch 244-node-card is at f00f00f, but the PR is at abc1234/,
    );
  });

  it('refuses uncommitted changes on the PR’s branch', () => {
    assert.match(
      describeHeadProblem({ ...pushed, hasUncommittedChanges: true }),
      /uncommitted changes/,
    );
  });
});

describe('media files', () => {
  it('names a downloaded file by its upload folder and name', () => {
    assert.equal(
      mediaFileName(`${MEDIA}/nodes-sim-pi-desktop-before.png`),
      'abc1234-20261202T070000Z-nodes-sim-pi-desktop-before.png',
    );
  });
});

describe('the Presentation comment', () => {
  const storyboard = buildStoryboard({
    ...buildInputs(),
    evidence: [API_ITEM],
  });
  const deckUrl = 'https://media.example/pr/270/deck/index.html';
  const body = renderPresentationComment(storyboard, deckUrl);

  it('links the deck in the PR’s media folder, which anyone who can read the PR can open', () => {
    assert.ok(body.startsWith(`${PRESENTATION_MARKER}\n## Presentation`));
    assert.ok(body.includes(`**[Open the deck](${deckUrl})**`));
    assert.doesNotMatch(body, /private|Share menu|PowerPoint|claude\.ai/);
  });

  it('says how to move through the deck, see the notes, save a PDF and hear a voiced deck', () => {
    assert.match(body, /arrow keys or a swipe/);
    assert.match(body, /N shows the speaker notes/);
    assert.match(body, /saves a PDF of one slide a page/);
    assert.match(
      body,
      /A voiced deck can be heard with Listen on each slide, or with Play all/,
    );
  });

  it('names stale and left-out evidence', () => {
    assert.match(body, /`configuration-api` at `0ld0000`/);
    assert.match(body, /`send-walkthrough` \(planned, but nothing on the PR/);
  });

  it('updates the marked comment, or posts one', async () => {
    const calls = [];
    const issueComments = {
      list: async () => [{ id: 7, body: `${PRESENTATION_MARKER}\nold` }],
      update: async (id, text) => calls.push(['update', id, text]),
      create: async (number, text) => {
        calls.push(['create', number, text]);
        return { id: 8 };
      },
    };
    assert.deepEqual(
      await publishMarkedComment(
        270,
        PRESENTATION_MARKER,
        'new',
        issueComments,
      ),
      { action: 'updated', commentId: 7 },
    );
    issueComments.list = async () => [];
    assert.deepEqual(
      await publishMarkedComment(
        270,
        PRESENTATION_MARKER,
        'new',
        issueComments,
      ),
      { action: 'posted', commentId: 8 },
    );
    assert.deepEqual(calls, [
      ['update', 7, 'new'],
      ['create', 270, 'new'],
    ]);
  });
});

describe('the present paths', () => {
  it('puts the deck page in the PR’s deck folder, beside the crops the narration adds', () => {
    const paths = describePresentPaths(270);
    assert.match(paths.deckPage, /dist\/showcase\/270\/deck\/index\.html$/);
    assert.match(paths.cropsDir, /dist\/showcase\/270\/deck\/crops$/);
  });
});

describe('arguments', () => {
  it('takes a command and a PR number', () => {
    assert.equal(parseArguments(['gather', '268']).pullRequest, 268);
    assert.deepEqual(parseArguments(['comment', '268', 'https://x']).rest, [
      'https://x',
    ]);
    assert.throws(() => parseArguments(['gather']), /Usage/);
    assert.throws(() => parseArguments(['comment', '268']), /Usage/);
    assert.throws(() => parseArguments(['publish', '268']), /Usage/);
  });

  it('takes --fresh for gather only', () => {
    assert.equal(parseArguments(['gather', '268', '--fresh']).isFresh, true);
    assert.equal(parseArguments(['gather', '268']).isFresh, false);
    assert.throws(() => parseArguments(['render', '268', '--fresh']), /Usage/);
    assert.throws(() => parseArguments(['gather', '268', '--force']), /Usage/);
  });

  it('takes present.sh’s command line as it is, with --fresh on either side of the PR number', () => {
    for (const commandLine of [
      ['--fresh', '301'],
      ['301', '--fresh'],
      ['gather', '--fresh', '301'],
    ]) {
      const parsed = parseArguments(commandLine);
      assert.equal(parsed.command.run.name, 'gatherAndRender');
      assert.equal(parsed.pullRequest, 301);
      assert.equal(parsed.isFresh, true);
    }
    assert.equal(parseArguments(['301']).isFresh, false);
  });

  it('prints usage for any other command line', () => {
    for (const commandLine of [
      ['--fresh'],
      ['--fresh', '301', '302'],
      ['--force', '301'],
      ['fresh', '301'],
      ['render', '--fresh', '301'],
    ]) {
      assert.throws(() => parseArguments(commandLine), /Usage/);
    }
  });

  it('takes stale with a PR number, to list what to capture again during review', () => {
    assert.equal(parseArguments(['stale', '268']).pullRequest, 268);
    assert.throws(() => parseArguments(['stale', '268', '--fresh']), /Usage/);
  });

  it('takes --draft for gather only, to look at the deck before review ends', () => {
    assert.equal(parseArguments(['312', '--draft']).isDraft, true);
    assert.equal(parseArguments(['312']).isDraft, false);
    assert.throws(() => parseArguments(['stale', '312', '--draft']), /Usage/);
    assert.throws(() => parseArguments(['render', '312', '--draft']), /Usage/);
  });

  it('takes --plan <file> for gather and stale, for a PR that is only part of its issue', () => {
    const gathered = parseArguments([
      '312',
      '--draft',
      '--plan',
      'plans/283.json',
    ]);
    assert.equal(gathered.pullRequest, 312);
    assert.equal(gathered.planFile, 'plans/283.json');
    assert.equal(
      parseArguments(['stale', '--plan', 'plans/283.json', '312']).planFile,
      'plans/283.json',
    );
    assert.equal(parseArguments(['312']).planFile, null);
    assert.throws(() => parseArguments(['312', '--plan']), /Usage/);
    assert.throws(
      () => parseArguments(['render', '312', '--plan', 'x.json']),
      /Usage/,
    );
  });
});

describe('the gate at head', () => {
  const head = 'abc1234def5678';
  const passed = {
    id: 2,
    name: 'gate',
    head_sha: head,
    status: 'completed',
    conclusion: 'success',
    html_url: 'https://github.com/run/2',
  };

  it('takes the latest gate run, ignoring other checks', () => {
    const failedEarlier = { ...passed, id: 1, conclusion: 'failure' };
    const otherCheck = { ...passed, id: 3, name: 'server-package' };
    assert.equal(findGateRun([failedEarlier, passed, otherCheck]), passed);
    assert.equal(findGateRun([otherCheck]), null);
  });

  it('accepts a gate that passed', () => {
    assert.equal(describeGateProblem(passed, head), null);
  });

  it('refuses when no gate ran, it is running, or it failed', () => {
    assert.match(
      describeGateProblem(null, head),
      /no "gate" check has run at head abc1234/,
    );
    assert.match(
      describeGateProblem(
        { ...passed, status: 'in_progress', conclusion: null },
        head,
      ),
      /still running/,
    );
    assert.match(
      describeGateProblem({ ...passed, conclusion: 'failure' }, head),
      /the gate ended failure at head abc1234/,
    );
  });
});

describe('an existing storyboard', () => {
  it('is rebuilt only with --fresh, and the refusal says the narration is kept', () => {
    assert.match(
      describeStoryboardProblem({ head: 'abc1234def' }, 'abc1234def', false),
      /the words in narration.json are kept/,
    );
    assert.doesNotMatch(
      describeStoryboardProblem({ head: 'abc1234def' }, 'abc1234def', false),
      /lose/,
    );
    assert.match(
      describeStoryboardProblem({ head: 'abc1234def' }, 'abc1234def', false),
      /already built, at this same head/,
    );
    assert.match(
      describeStoryboardProblem({ head: '0ld0000aaa' }, 'abc1234def', false),
      /at 0ld0000, before head abc1234/,
    );
    assert.equal(
      describeStoryboardProblem({ head: 'abc1234def' }, 'abc1234def', true),
      null,
    );
    assert.equal(describeStoryboardProblem(null, 'abc1234def', false), null);
  });

  it('lets a draft built before review be replaced without --fresh', () => {
    assert.equal(
      describeStoryboardProblem(
        { head: 'abc1234def', isDraft: true },
        'abc1234def',
        false,
      ),
      null,
    );
  });
});
