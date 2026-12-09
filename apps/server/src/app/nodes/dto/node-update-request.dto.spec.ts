import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { NodeUpdateRequestDto } from './node-update-request.dto';

function isAcceptedVersion(version: unknown): boolean {
  return (
    validateSync(plainToInstance(NodeUpdateRequestDto, { version })).length ===
    0
  );
}

describe('NodeUpdateRequestDto', () => {
  it.each(['1.1.1', '1.6.5-dev+6ce9115'])('takes %s', (version) => {
    expect(isAcceptedVersion(version)).toBe(true);
  });

  it.each(['latest', '1.6', '1.6.5~dev+6ce9115', 7])(
    'refuses %s',
    (version) => {
      expect(isAcceptedVersion(version)).toBe(false);
    },
  );
});
