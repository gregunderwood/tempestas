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
  it('takes a request to upgrade the unit first', () => {
    expect(
      validateSync(
        plainToInstance(UpgradeRequestDto, {
          release: '0.5.0',
          shouldUpgradeUnitFirst: true,
        }),
      ),
    ).toEqual([]);
  });

  it('refuses anything but a boolean for it', () => {
    expect(
      validateSync(
        plainToInstance(UpgradeRequestDto, {
          release: '0.5.0',
          shouldUpgradeUnitFirst: 'yes',
        }),
      ),
    ).not.toEqual([]);
  });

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
