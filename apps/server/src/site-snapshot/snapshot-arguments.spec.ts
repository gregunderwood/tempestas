import { parseSnapshotArguments } from './snapshot-arguments';
import { DEFAULT_HISTORY_DAYS } from './site-snapshot';

const REQUIRED_FLAGS = [
  '--source-controller',
  'elantris',
  '--output',
  'out.jsonl.gz',
];

describe('parseSnapshotArguments', () => {
  it('reads every flag', () => {
    expect(
      parseSnapshotArguments([
        ...REQUIRED_FLAGS,
        '--server-version',
        '1.2.0',
        '--days',
        '7',
      ]),
    ).toEqual({
      sourceController: 'elantris',
      output: 'out.jsonl.gz',
      serverVersion: '1.2.0',
      historyDays: 7,
    });
  });

  it('defaults the window and leaves the server version unknown', () => {
    expect(parseSnapshotArguments(REQUIRED_FLAGS)).toEqual({
      sourceController: 'elantris',
      output: 'out.jsonl.gz',
      serverVersion: null,
      historyDays: DEFAULT_HISTORY_DAYS,
    });
  });

  it.each([
    ['a missing source controller', ['--output', 'out.jsonl.gz']],
    ['a missing output', ['--source-controller', 'elantris']],
    ['zero days', [...REQUIRED_FLAGS, '--days', '0']],
    ['days that are not a number', [...REQUIRED_FLAGS, '--days', 'abc']],
    ['part of a day', [...REQUIRED_FLAGS, '--days', '1.5']],
    ['a misspelt flag', [...REQUIRED_FLAGS, '--day', '7']],
  ])('rejects %s as a usage mistake', (_description, commandLine) => {
    expect(parseSnapshotArguments(commandLine)).toBeNull();
  });
});
