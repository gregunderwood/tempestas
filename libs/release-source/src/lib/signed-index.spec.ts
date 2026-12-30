import { parseHubContractRange } from './signed-index';

describe('parseHubContractRange', () => {
  it('reads the range the hub package is stamped with', () => {
    expect(parseHubContractRange('1.0-1.2')).toEqual({
      major: 1,
      oldestMinor: 0,
      newestMinor: 2,
    });
  });

  it.each(['', '1.0', '1.2-1.0', '1.0-2.0', '1.0-1.1-1.2', '1-2'])(
    'reads no range from "%s"',
    (text) => {
      expect(parseHubContractRange(text)).toBeNull();
    },
  );
});
