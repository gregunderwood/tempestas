import { RelayStatePipe, describeRelayState } from './relay-state';

describe('describeRelayState', () => {
  it('says ON in capitals for an energised relay', () => {
    expect(describeRelayState(true)).toBe('ON');
  });

  it('says off for an idle relay', () => {
    expect(describeRelayState(false)).toBe('off');
  });
});

describe('RelayStatePipe', () => {
  it('words a relay the same way as describeRelayState', () => {
    const pipe = new RelayStatePipe();
    expect([pipe.transform(true), pipe.transform(false)]).toEqual([
      'ON',
      'off',
    ]);
  });
});
