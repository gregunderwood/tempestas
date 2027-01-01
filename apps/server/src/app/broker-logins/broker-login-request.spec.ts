import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  composeBrokerLoginRequestLine,
  isRefusedAsExisting,
  parseBrokerLoginOutcome,
  readGeneratedPassword,
} from './broker-login-request';

const OUTCOME = {
  request: 'login-1',
  action: 'make',
  kind: 'node',
  machine: 'patji',
  login: 'patji',
  state: 'made',
  reason: '',
  updatedAt: '2026-12-27T00:00:00Z',
};

describe('the broker-login helper’s request and status', () => {
  it('composes the one line the helper reads', () => {
    expect(
      composeBrokerLoginRequestLine('login-1', {
        action: 'remove',
        kind: 'follower',
        machine: 'elantris',
      }),
    ).toBe('login-1 remove follower elantris\n');
  });

  it('reads a status the helper wrote', () => {
    expect(parseBrokerLoginOutcome(JSON.stringify(OUTCOME))).toEqual({
      request: 'login-1',
      login: 'patji',
      state: 'made',
      reason: '',
    });
  });

  it('reads a status an earlier release’s helper wrote, which named the machine by another key', () => {
    const { machine, ...rest } = OUTCOME;
    expect(
      parseBrokerLoginOutcome(JSON.stringify({ ...rest, box: machine })),
    ).toEqual(parseBrokerLoginOutcome(JSON.stringify(OUTCOME)));
  });

  it('knows the helper’s own words for a login that is already there', () => {
    const helper = readFileSync(
      join(__dirname, '../../../packaging/run-broker-login'),
      'utf8',
    );
    const reasonInHelper =
      /has_broker_client "\$login" \|\| refuse "\$login (already .*)"/;
    const reason = `patji ${reasonInHelper.exec(helper)?.[1]}`;
    expect(isRefusedAsExisting({ ...OUTCOME, state: 'refused', reason })).toBe(
      true,
    );
    expect(
      isRefusedAsExisting({
        ...OUTCOME,
        state: 'refused',
        reason: 'patji is this controller’s own login.',
      }),
    ).toBe(false);
  });

  it.each([
    ['text that is not JSON', 'made'],
    ['a list', '[]'],
    ['null', 'null'],
    [
      'a state the helper never writes',
      JSON.stringify({ ...OUTCOME, state: 'granted' }),
    ],
    ['no reason', JSON.stringify({ ...OUTCOME, reason: undefined })],
  ])('reads nothing from %s', (_why, text) => {
    expect(parseBrokerLoginOutcome(text)).toBeNull();
  });

  it.each([
    ['too short', 'abc\n'],
    [
      'with characters the helper never uses',
      'Abcdefghijklmnopqrstuvwxyz01234$\n',
    ],
    ['on two lines', 'Abcdefghijklmnop\nqrstuvwxyz012345\n'],
  ])('takes no password %s', (_why, text) => {
    expect(readGeneratedPassword(text)).toBeNull();
  });
});
