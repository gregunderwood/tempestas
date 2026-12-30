import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { NodeRebootRequestDto } from './node-reboot-request.dto';

function isAccepted(body: object): boolean {
  return validateSync(plainToInstance(NodeRebootRequestDto, body)).length === 0;
}

describe('NodeRebootRequestDto', () => {
  it.each([{ hostBootId: 'host-boot-1' }, { hostBootId: null }])(
    'takes %j',
    (body) => {
      expect(isAccepted(body)).toBe(true);
    },
  );

  it.each([{}, { hostBootId: '' }, { hostBootId: 7 }])('refuses %j', (body) => {
    expect(isAccepted(body)).toBe(false);
  });
});
