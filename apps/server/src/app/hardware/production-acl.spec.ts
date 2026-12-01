import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BROKER_ENVIRONMENT_MARKER_TOPIC } from '@tempestas/domain';

const PRODUCTION_ACL = resolve(
  __dirname,
  '../../../../broker/mosquitto/tempestas.acl',
);
const VIRTUAL_ENVIRONMENT_ACL = resolve(
  __dirname,
  '../../../../../tools/sandbox/conf/virtual-environment.acl',
);
const VIRTUAL_NODE_ACL = resolve(
  __dirname,
  '../../../../../tools/sandbox/conf/virtual-node.acl',
);
const NODE_PLACEHOLDER = /NODE_ID/g;
const PRODUCTION_NODE = 'elantris';
const WRITING_ACCESSES = new Set(['write', 'readwrite']);
const SUBSTITUTED_LEVEL = /%[uc]/;

interface Grant {
  access: string;
  topicPattern: string;
  line: string;
}

function readGrants(aclPath: string): Grant[] {
  return readFileSync(aclPath, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^(topic|pattern)\s/.test(line))
    .map(parseGrant);
}

function parseGrant(line: string): Grant {
  const [, ...words] = line.split(/\s+/);
  const hasAccessWord = words.length > 1;
  return {
    access: hasAccessWord ? words[0] : 'readwrite',
    topicPattern: hasAccessWord ? words.slice(1).join(' ') : words[0],
    line,
  };
}

function doesPatternCover(topicPattern: string, topic: string): boolean {
  const patternLevels = topicPattern.split('/');
  const topicLevels = topic.split('/');
  for (const [index, patternLevel] of patternLevels.entries()) {
    if (patternLevel === '#') return true;
    if (index >= topicLevels.length) return false;
    const isWildcardLevel =
      patternLevel === '+' || SUBSTITUTED_LEVEL.test(patternLevel);
    if (!isWildcardLevel && patternLevel !== topicLevels[index]) return false;
  }
  return patternLevels.length === topicLevels.length;
}

function findMarkerWriters(aclPath: string): string[] {
  return readGrants(aclPath)
    .filter((grant) => WRITING_ACCESSES.has(grant.access))
    .filter((grant) =>
      doesPatternCover(grant.topicPattern, BROKER_ENVIRONMENT_MARKER_TOPIC),
    )
    .map((grant) => grant.line);
}

function listRuleLines(aclText: string): string[] {
  return aclText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^(user|topic|pattern)\s/.test(line));
}

function readUserBlock(aclPath: string, user: string): string[] {
  const lines = listRuleLines(readFileSync(aclPath, 'utf8'));
  const start = lines.indexOf(`user ${user}`);
  const end = lines.findIndex(
    (line, index) => index > start && line.startsWith('user '),
  );
  return lines.slice(start, end < 0 ? undefined : end);
}

describe('the production broker ACL', () => {
  it('lets no identity write the environment marker, so a real broker can never carry one', () => {
    expect(findMarkerWriters(PRODUCTION_ACL)).toEqual([]);
  });

  it("is checked by a matcher that finds a virtual environment's broker writing its marker", () => {
    expect(findMarkerWriters(VIRTUAL_ENVIRONMENT_ACL)).toEqual([
      `topic write ${BROKER_ENVIRONMENT_MARKER_TOPIC}`,
    ]);
  });

  it.each([
    ['tempestas/v1/#', true],
    ['tempestas/+/broker/environment', true],
    ['tempestas/v1/%u/environment', true],
    ['tempestas/v1/broker', false],
    ['tempestas/v1/broker/environment/extra', false],
    ['tempestas/v1/node/+/status', false],
  ])('judges whether %s covers the marker', (topicPattern, isCovered) => {
    expect(
      doesPatternCover(topicPattern, BROKER_ENVIRONMENT_MARKER_TOPIC),
    ).toBe(isCovered);
  });
});

describe("a virtual environment's block for a node production does not name", () => {
  it("grants exactly what a production node's block does, so a made-up node meets the same denials", () => {
    const virtualNodeLines = listRuleLines(
      readFileSync(VIRTUAL_NODE_ACL, 'utf8').replace(
        NODE_PLACEHOLDER,
        PRODUCTION_NODE,
      ),
    );

    expect(virtualNodeLines).toEqual(
      readUserBlock(PRODUCTION_ACL, PRODUCTION_NODE),
    );
  });

  it('never writes the environment marker', () => {
    expect(findMarkerWriters(VIRTUAL_NODE_ACL)).toEqual([]);
  });
});
