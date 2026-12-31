import { Clipboard } from '@angular/cdk/clipboard';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { of, throwError } from 'rxjs';
import {
  MachineKind,
  NodeStatus,
  WaitingMachineState,
  type AddedMachine,
  type Node,
  type WaitingMachine,
} from '@tempestas/domain';
import { ApiService } from '../../core/api.service';
import { findButton } from '../../testing/find-button';
import {
  kindOffers,
  PICO_REASON,
  waitingMachine,
  WEB_APP_REASON,
} from './add-hardware-fixtures';
import {
  AddHardwareDialog,
  type AddHardwareDialogData,
} from './add-hardware-dialog';

const COMMAND =
  'curl -fsS http://leader.local:8642/join | sudo sh -s -- ABCD-EFGH-JKMN';
const ADDED: AddedMachine = {
  machine: waitingMachine(),
  code: 'ABCD-EFGH-JKMN',
  command: COMMAND,
};
const MAKE_COMMAND = 'Make its command';

function renderDialog() {
  const waitingMachines = signal<WaitingMachine[]>([]);
  const nodes = signal<Node[]>([]);
  const dialogRef = { close: vi.fn(), disableClose: false };
  const addHardware = vi.fn().mockReturnValue(of(ADDED));
  const cancelMachine = vi.fn(() => of(undefined));
  const copy = vi.fn(() => true);
  const data: AddHardwareDialogData = {
    offers: signal(kindOffers()),
    waitingMachines,
    nodes,
  };
  TestBed.configureTestingModule({
    imports: [AddHardwareDialog],
    providers: [
      provideZonelessChangeDetection(),
      { provide: ApiService, useValue: { addHardware, cancelMachine } },
      { provide: MAT_DIALOG_DATA, useValue: data },
      { provide: MatDialogRef, useValue: dialogRef },
      { provide: Clipboard, useValue: { copy } },
    ],
  });
  const fixture = TestBed.createComponent(AddHardwareDialog);
  const dialog = fixture.nativeElement as HTMLElement;
  const render = (): void => {
    TestBed.tick();
    fixture.detectChanges();
  };
  const typeName = (typed: string): void => {
    const name = dialog.querySelector('input');
    if (!name) throw new Error('No name field');
    name.value = typed;
    name.dispatchEvent(new Event('input'));
    render();
  };
  const chooseHardware = (label: string): void => {
    findHardwareChoice(dialog, label).click();
    render();
  };
  render();
  return {
    dialog,
    dialogRef,
    waitingMachines,
    nodes,
    addHardware,
    cancelMachine,
    copy,
    render,
    typeName,
    chooseHardware,
    addBench: () => {
      chooseHardware('Agent');
      typeName('bench-machine');
      findButton(dialog, MAKE_COMMAND).click();
      render();
    },
  };
}

function findHardwareChoice(
  dialog: HTMLElement,
  label: string,
): HTMLButtonElement {
  const choice = [
    ...dialog.querySelectorAll<HTMLButtonElement>('.temp-choice'),
  ].find((button) => button.querySelector('strong')?.textContent === label);
  if (!choice) throw new Error(`No "${label}" to choose`);
  return choice;
}

function listKinds(
  dialog: HTMLElement,
): { label: string | undefined; isDisabled: boolean | undefined }[] {
  return [...dialog.querySelectorAll('mat-radio-button')].map((option) => ({
    label: option.textContent?.trim(),
    isDisabled: option.querySelector('input')?.disabled,
  }));
}

describe('AddHardwareDialog', () => {
  it('asks for a controller or an agent before anything else', () => {
    const { dialog } = renderDialog();
    expect(dialog.textContent).toContain('What are you adding?');
    expect(dialog.querySelector('form')).toBeNull();
  });

  it('offers a Linux agent or a Pico as an agent, and says why one cannot be added', () => {
    const { dialog, chooseHardware } = renderDialog();
    chooseHardware('Agent');
    expect(listKinds(dialog)).toEqual([
      { label: 'Linux agent', isDisabled: false },
      { label: 'Pico', isDisabled: true },
    ]);
    expect(dialog.textContent).toContain(PICO_REASON);
    expect(findButton(dialog, MAKE_COMMAND).disabled).toBe(true);
  });

  it('offers an agent with a web app as a controller, and makes no command while it cannot be added', () => {
    const { dialog, chooseHardware, typeName, addHardware } = renderDialog();
    chooseHardware('Controller');
    typeName('attic');
    expect(listKinds(dialog)).toEqual([
      { label: 'Agent and web app', isDisabled: true },
    ]);
    expect(dialog.textContent).toContain(WEB_APP_REASON);
    expect(findButton(dialog, MAKE_COMMAND).disabled).toBe(true);
    dialog.querySelector('form')?.dispatchEvent(new Event('submit'));
    expect(addHardware).not.toHaveBeenCalled();
  });

  it('goes back to the first choice, and keeps the name typed', () => {
    const { dialog, chooseHardware, typeName, render } = renderDialog();
    chooseHardware('Controller');
    typeName('attic');
    findButton(dialog, 'Back').click();
    render();
    chooseHardware('Agent');
    expect(dialog.querySelector('input')?.value).toBe('attic');
    expect(findButton(dialog, MAKE_COMMAND).disabled).toBe(false);
  });

  it('moves focus to the first question on going back, so it is read out', () => {
    const { dialog, chooseHardware, render } = renderDialog();
    document.body.append(dialog);
    chooseHardware('Agent');
    findButton(dialog, 'Back').click();
    render();
    expect(document.activeElement?.textContent?.trim()).toBe(
      'What are you adding?',
    );
    dialog.remove();
  });

  it('shows the command once made, and keeps a stray click from losing it', () => {
    const { dialog, dialogRef, addHardware, copy, addBench, render } =
      renderDialog();
    addBench();

    expect(addHardware).toHaveBeenCalledWith({
      name: 'bench-machine',
      kind: MachineKind.Agent,
      replacesNode: false,
    });
    expect(dialog.querySelector('pre')?.textContent).toBe(COMMAND);
    expect(dialogRef.disableClose).toBe(true);

    findButton(dialog, 'Copy command').click();
    render();
    expect(copy).toHaveBeenCalledWith(COMMAND);
    expect(findButton(dialog, 'Copied')).toBeDefined();
  });

  it('takes the command away as soon as the code is used, and says when the machine joined', () => {
    const { dialog, waitingMachines, nodes, addBench, render } = renderDialog();
    addBench();
    waitingMachines.set([waitingMachine()]);
    render();
    expect(dialog.querySelector('pre')).not.toBeNull();

    waitingMachines.set([
      waitingMachine({ state: WaitingMachineState.AwaitingHello }),
    ]);
    render();
    expect(dialog.querySelector('pre')).toBeNull();
    expect(dialog.textContent).toContain('used its code');

    nodes.set([{ slug: 'bench-machine', status: NodeStatus.Admitted } as Node]);
    waitingMachines.set([]);
    render();
    expect(dialog.textContent).toContain('bench-machine joined');
  });

  it('never says a machine joined when another said hello under its name first', () => {
    const { dialog, nodes, addBench, render } = renderDialog();
    addBench();
    nodes.set([{ slug: 'bench-machine', status: NodeStatus.Pending } as Node]);
    render();
    expect(dialog.textContent).toContain('not admitted');
    expect(dialog.textContent).not.toContain('joined');
    expect(dialog.querySelector('pre')).toBeNull();
  });

  describe('under a name a node has', () => {
    const REPLACED = {
      slug: 'bench-machine',
      status: NodeStatus.Admitted,
      lastSeenAt: '2026-12-27T11:59:00.000Z',
    } as Node;
    const REPLACEMENT = waitingMachine({ replacesNode: true });

    function renderNamedAsNode(node = REPLACED) {
      const rendered = renderDialog();
      rendered.nodes.set([node]);
      rendered.chooseHardware('Agent');
      rendered.typeName(node.slug);
      const confirm = (): void => {
        const checkbox =
          rendered.dialog.querySelector<HTMLInputElement>('mat-checkbox input');
        checkbox?.click();
        rendered.render();
      };
      return { ...rendered, confirm };
    }

    it('makes no command until the replacement is confirmed, and says what is kept', () => {
      const { dialog, addHardware, confirm } = renderNamedAsNode();
      expect(dialog.textContent).toContain('already named bench-machine');
      expect(dialog.textContent).toContain('until you send its');
      expect(findButton(dialog, MAKE_COMMAND).disabled).toBe(true);

      confirm();
      findButton(dialog, MAKE_COMMAND).click();
      expect(addHardware).toHaveBeenCalledWith({
        name: 'bench-machine',
        kind: MachineKind.Agent,
        replacesNode: true,
      });
    });

    it('asks again when the name changes to another node', () => {
      const { dialog, nodes, typeName, confirm } = renderNamedAsNode();
      confirm();
      nodes.set([REPLACED, { ...REPLACED, slug: 'other-machine' }]);
      typeName('other-machine');
      expect(findButton(dialog, MAKE_COMMAND).disabled).toBe(true);
    });

    it('says a disabled node stays disabled', () => {
      const { dialog } = renderNamedAsNode({
        ...REPLACED,
        status: NodeStatus.Disabled,
      });
      expect(dialog.textContent).toContain('Still disabled');
    });

    it.each([
      [
        'joined once the new machine says hello',
        '2026-12-27T12:06:00.000Z',
        'joined in place',
      ],
      ['ended when it never does', REPLACED.lastSeenAt, 'no longer works'],
    ])('is %s', (_ending, lastSeenAt, words) => {
      const { dialog, addHardware, waitingMachines, nodes, confirm, render } =
        renderNamedAsNode();
      addHardware.mockReturnValue(of({ ...ADDED, machine: REPLACEMENT }));
      confirm();
      findButton(dialog, MAKE_COMMAND).click();
      render();
      expect(dialog.querySelector('pre')?.textContent).toBe(COMMAND);

      waitingMachines.set([
        {
          ...REPLACEMENT,
          state: WaitingMachineState.AwaitingHello,
          codeUsedAt: '2026-12-27T12:05:00.000Z',
        },
      ]);
      render();
      expect(dialog.textContent).toContain(
        'The machine it replaces is cut off',
      );

      nodes.set([{ ...REPLACED, lastSeenAt }]);
      waitingMachines.set([]);
      render();
      expect(dialog.textContent).toContain(words);
    });
  });

  it('says the code no longer works once the machine leaves the list', () => {
    const { dialog, waitingMachines, addBench, render } = renderDialog();
    addBench();
    waitingMachines.set([waitingMachine()]);
    render();
    waitingMachines.set([]);
    render();
    expect(dialog.textContent).toContain('no longer works');
    expect(dialog.querySelector('pre')).toBeNull();
  });

  it('cancels the machine and closes', () => {
    const { dialog, dialogRef, cancelMachine, addBench } = renderDialog();
    addBench();
    findButton(dialog, 'Cancel this machine').click();
    expect(cancelMachine).toHaveBeenCalledWith('bench-machine-id');
    expect(dialogRef.close).toHaveBeenCalled();
  });

  it('keeps the form to try again when the server refuses', () => {
    const { dialog, addHardware, addBench } = renderDialog();
    addHardware.mockReturnValue(throwError(() => new Error('taken')));
    addBench();
    expect(findButton(dialog, MAKE_COMMAND).disabled).toBe(false);
  });
});
