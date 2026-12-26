import {
  buildUnitStepRequestId,
  buildUpgradeRequestId,
  composeReleaseRequestLine,
  composeUnitStepRequestLine,
  isRequestableRelease,
  readReleaseRequestLine,
} from './release-request';

describe('isRequestableRelease', () => {
  it.each(['0.5.0', '0.5.0-rc.1', '12.0.3-beta'])('takes %s', (release) => {
    expect(isRequestableRelease(release)).toBe(true);
  });

  it.each([
    'v0.5.0',
    '0.5',
    '0.5.0+3.gec887cd',
    '0.5.0; rm -rf /',
    '0.5.0\n',
    '0.5.0 tempestas-agent',
    '',
    5,
    null,
  ])('refuses %j', (release) => {
    expect(isRequestableRelease(release)).toBe(false);
  });
});

describe('the request line', () => {
  it('is the request id, the word release and the release, on one line', () => {
    expect(
      composeReleaseRequestLine({
        request: buildUpgradeRequestId('7f3c'),
        release: '0.5.0',
      }),
    ).toBe('system-7f3c release 0.5.0\n');
  });

  it('is never written for a release the unit would refuse', () => {
    expect(() =>
      composeReleaseRequestLine({ request: 'system-1', release: '0.5.0 x' }),
    ).toThrow();
  });

  it('is never written for a request id the unit would refuse', () => {
    expect(() =>
      composeReleaseRequestLine({ request: 'system 1', release: '0.5.0' }),
    ).toThrow();
  });

  it('reads back as the request it was', () => {
    expect(readReleaseRequestLine('system-7f3c release 0.5.0\n')).toEqual({
      request: 'system-7f3c',
      release: '0.5.0',
    });
  });

  it('reads a package request, or anything else, as no release request', () => {
    expect(
      readReleaseRequestLine('nodes-page-42 tempestas-agent 1.6.0\n'),
    ).toBeNull();
    expect(readReleaseRequestLine('')).toBeNull();
  });
});

describe('the unit step line', () => {
  it('asks for tempestas-upgrade alone, under the release request id with -unit', () => {
    expect(
      composeUnitStepRequestLine({
        request: buildUnitStepRequestId('system-7f3c'),
        version: '0.5.0~rc.2',
      }),
    ).toBe('system-7f3c-unit tempestas-upgrade 0.5.0~rc.2\n');
  });

  it.each(['0.5.0 tempestas-agent', '0.5.0+', '1:0.5.0', '../0.5.0', ''])(
    'is never written for the version %j',
    (version) => {
      expect(() =>
        composeUnitStepRequestLine({ request: 'system-1-unit', version }),
      ).toThrow();
    },
  );

  it('reads back as no release request', () => {
    expect(
      readReleaseRequestLine('system-7f3c-unit tempestas-upgrade 0.5.0\n'),
    ).toBeNull();
  });
});
