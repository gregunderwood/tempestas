import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  listTypedSecrets,
  listTypedTexts,
  parseTypedSteps,
} from './typed-steps.mjs';

const INSTALL_STEPS = `# Installs from a blank slate
host taldain

timeout 120
wait gunderwood@taldain
type sudo apt install ./tempestas.deb
wait Start a new system
key Down 2
key Enter
type-secret DEMO_ADMIN_PASSWORD
pause 1.5
`;

describe('reading a typed session', () => {
  it('reads each step, skipping comments and blank lines', () => {
    const script = parseTypedSteps(INSTALL_STEPS);
    assert.equal(script.host, 'taldain');
    assert.deepEqual(script.steps, [
      { kind: 'timeout', seconds: 120, line: 4 },
      { kind: 'wait', text: 'gunderwood@taldain', line: 5 },
      { kind: 'type', text: 'sudo apt install ./tempestas.deb', line: 6 },
      { kind: 'wait', text: 'Start a new system', line: 7 },
      { kind: 'key', name: 'Down', count: 2, line: 8 },
      { kind: 'key', name: 'Enter', count: 1, line: 9 },
      { kind: 'type-secret', variable: 'DEMO_ADMIN_PASSWORD', line: 10 },
      { kind: 'pause', seconds: 1.5, line: 11 },
    ]);
  });

  it('keeps the text typed as written, spaces included', () => {
    const script = parseTypedSteps('type echo  "two  spaces"\n');
    assert.equal(script.steps[0].text, 'echo  "two  spaces"');
  });

  it('runs locally when no host is given', () => {
    assert.equal(parseTypedSteps('type ls\n').host, null);
  });

  it('lists what it types and the variables it types from', () => {
    const script = parseTypedSteps(INSTALL_STEPS);
    assert.deepEqual(listTypedTexts(script), [
      'sudo apt install ./tempestas.deb',
    ]);
    assert.deepEqual(listTypedSecrets(script), ['DEMO_ADMIN_PASSWORD']);
  });
});

describe('refusing a step script it cannot follow', () => {
  const refusals = [
    ['an unknown step', 'press Enter', /line 1: unknown step "press"/],
    ['an unknown key', 'key Home', /line 1: key needs a key/],
    [
      'a key named after an object method',
      'key toString',
      /line 1: key needs a key/,
    ],
    [
      'a step named after an object method',
      'constructor hi',
      /line 1: unknown step "constructor"/,
    ],
    ['a count of none', 'key Down 0', /line 1: key needs a key/],
    ['a pause of nothing', 'pause 0', /line 1: pause needs a number/],
    ['a timeout in words', 'timeout soon', /line 1: timeout needs a number/],
    ['a wait for nothing', 'wait   ', /line 1: wait needs the text/],
    ['a type of nothing', 'type', /line 1: type needs the text/],
    ['a secret with no variable', 'type-secret', /line 1: type-secret needs/],
    [
      'two hosts',
      'host taldain\nhost elantris',
      /line 2: a session has one host/,
    ],
    [
      'a host after the first step',
      'type ls\nhost taldain',
      /line 2: the host comes before the first step/,
    ],
    [
      'a host that is not a name',
      'host user@taldain',
      /line 1: "user@taldain"/,
    ],
  ];
  for (const [description, text, expected] of refusals) {
    it(`refuses ${description}, naming its line`, () => {
      assert.throws(() => parseTypedSteps(text), expected);
    });
  }
});
