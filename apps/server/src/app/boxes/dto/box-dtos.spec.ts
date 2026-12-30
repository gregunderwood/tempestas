import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { BoxKind } from '@tempestas/domain';
import { AddBoxDto } from './add-box.dto';
import { JoinBoxDto } from './join-box.dto';

function findRefusedFields(dto: object): string[] {
  return validateSync(dto).map((problem) => problem.property);
}

describe('box requests', () => {
  it('takes a name and a kind the product knows', () => {
    const readRefused = (box: object) =>
      findRefusedFields(plainToInstance(AddBoxDto, box));

    expect(readRefused({ name: 'bench-box', kind: BoxKind.Agent })).toEqual([]);
    expect(readRefused({ name: 'bench-box', kind: 'toaster' })).toEqual([
      'kind',
    ]);
    expect(readRefused({ kind: BoxKind.Agent })).toEqual(['name']);
  });

  it('takes any short code, whatever its shape, and nothing else', () => {
    const readRefused = (request: object) =>
      findRefusedFields(plainToInstance(JoinBoxDto, request));

    expect(readRefused({ code: '0000-0000' })).toEqual([]);
    expect(readRefused({ code: 'x'.repeat(65) })).toEqual(['code']);
    expect(readRefused({ code: 7 })).toEqual(['code']);
  });
});
