import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { UpgradeRequestDto } from './upgrade-request.dto';

function isAcceptedRelease(release: unknown): boolean {
  return (
    validateSync(plainToInstance(UpgradeRequestDto, { release })).length === 0
  );
}

describe('UpgradeRequestDto', () => {
  it.each(['0.5.0', '0.5.0-rc.1'])('takes %s', (release) => {
    expect(isAcceptedRelease(release)).toBe(true);
  });

  it.each(['0.5.0; rm -rf /', 'v0.5.0', '0.5.0+3.gec887cd', '0.5', 5, null])(
    'refuses %s',
    (release) => {
      expect(isAcceptedRelease(release)).toBe(false);
    },
  );
});
