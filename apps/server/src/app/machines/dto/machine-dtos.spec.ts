import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { MachineKind } from '@tempestas/domain';
import { AddMachineDto } from './add-machine.dto';
import { JoinMachineDto } from './join-machine.dto';

function findRefusedFields(dto: object): string[] {
  return validateSync(dto).map((problem) => problem.property);
}

describe('machine requests', () => {
  it('takes a name and a kind the product knows', () => {
    const readRefused = (machine: object) =>
      findRefusedFields(plainToInstance(AddMachineDto, machine));

    expect(
      readRefused({ name: 'bench-machine', kind: MachineKind.Agent }),
    ).toEqual([]);
    expect(readRefused({ name: 'bench-machine', kind: 'toaster' })).toEqual([
      'kind',
    ]);
    expect(readRefused({ kind: MachineKind.Agent })).toEqual(['name']);
  });

  it('takes any short code, whatever its shape, and nothing else', () => {
    const readRefused = (request: object) =>
      findRefusedFields(plainToInstance(JoinMachineDto, request));

    expect(readRefused({ code: '0000-0000' })).toEqual([]);
    expect(readRefused({ code: 'x'.repeat(65) })).toEqual(['code']);
    expect(readRefused({ code: 7 })).toEqual(['code']);
  });
});
