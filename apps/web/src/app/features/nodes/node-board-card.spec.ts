import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import {
  BoardBus,
  NodeRebootOutcome,
  type BoardReport,
  type Node,
  type NodeRebootRequest,
  type OrderedReboot,
} from '@tempestas/domain';
import { NodeBoardCard } from './node-board-card';
import {
  boardReport,
  configurableNode,
  configurationSend,
} from './node-configuration-fixtures';

const ONE_WIRE_ON_17 = { isI2cOn: false, oneWirePin: 17 };

function nodeWith(
  board: Partial<BoardReport>,
  overrides: Partial<Node> = {},
): Node {
  return configurableNode(
    {
      boardSettings: ONE_WIRE_ON_17,
      runningSend: configurationSend({ boardSettings: ONE_WIRE_ON_17 }),
    },
    { board: boardReport(board), ...overrides },
  );
}

function reboot(overrides: Partial<OrderedReboot> = {}): OrderedReboot {
  return {
    id: 'reboot-1',
    orderedAt: '2026-12-01T12:00:00Z',
    outcome: NodeRebootOutcome.Ordered,
    reason: null,
    ...overrides,
  };
}

function renderCard(shown: Node) {
  TestBed.configureTestingModule({
    imports: [NodeBoardCard],
    providers: [provideZonelessChangeDetection()],
  });
  const fixture = TestBed.createComponent(NodeBoardCard);
  fixture.componentRef.setInput('node', shown);
  const reboots: NodeRebootRequest[] = [];
  fixture.componentInstance.rebootConfirmed.subscribe((shown) =>
    reboots.push(shown),
  );
  fixture.detectChanges();
  const card = fixture.nativeElement as HTMLElement;
  const findButton = (label: string) =>
    [...card.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === label,
    );
  return {
    card,
    findButton,
    reboots,
    click(label: string) {
      findButton(label)?.click();
      fixture.detectChanges();
    },
    setInput(name: string, value: unknown) {
      fixture.componentRef.setInput(name, value);
      fixture.detectChanges();
    },
  };
}

describe('NodeBoardCard', () => {
  it('shows the model, the buses, the probes and each boot level', () => {
    const { card } = renderCard(
      nodeWith({
        oneWirePin: 17,
        probes: [{ rom: '28-0316a279d1ff', temperatureC: 4.31 }],
      }),
    );

    expect(card.textContent).toContain('Raspberry Pi Zero W Rev 1.1');
    expect(card.textContent).toContain('On, BCM 17');
    expect(card.textContent).toContain('28-0316a279d1ff');
    expect(card.textContent).toContain('4.3 °C');
    expect(card.textContent).toContain('nothing holds it while the Pi boots');
  });

  it('says why a node shows no board, and offers nothing', () => {
    const { card, findButton } = renderCard(configurableNode());

    expect(card.textContent).toContain('This agent');
    expect(findButton('Reboot')).toBeUndefined();
    expect(findButton('Edit board')).toBeUndefined();
  });

  it('warns that a node rolled back to an older agent keeps its last boot levels', () => {
    const { card, setInput } = renderCard(
      configurableNode({ strandedBootLevels: [{ pin: 20, level: 0 }] }),
    );

    expect(card.textContent).toContain('keeps the boot levels it was');
    expect(card.textContent).toContain(
      'Exhaust Fan (BCM 20): held low at every boot, not high',
    );

    setInput('node', configurableNode());
    expect(card.textContent).not.toContain('keeps the boot levels it was');
  });

  it('asks before it reboots, and says the relays are unsupervised', () => {
    const { card, click, reboots } = renderCard(
      nodeWith({ isRebootNeeded: true }),
    );
    expect(card.textContent).toContain('Reboot needed');

    click('Reboot');
    expect(reboots).toEqual([]);
    expect(card.textContent).toContain('relays are unsupervised');
    expect(card.textContent).toContain('Its hold time does not cover a reboot');
    expect(card.textContent).toContain('Exhaust Fan (BCM 20)');
    expect(card.textContent).toContain(
      'If tempestas itself runs on this machine',
    );
    expect(card.textContent).toContain(
      'holds its relays as they are, on or off, for its own hold time of up to 15 min',
    );

    click('Reboot now');
    expect(reboots).toEqual([{ hostBootId: 'host-boot-1' }]);
  });

  it.each([
    ['goes offline', nodeWith({}, { online: false })],
    ['has started again', nodeWith({ hostBootId: 'host-boot-2' })],
  ])(
    'drops the question when the node %s, and does not bring it back',
    (_case, changed) => {
      const { card, click, setInput, reboots } = renderCard(nodeWith({}));
      click('Reboot');

      setInput('node', changed);
      setInput('node', nodeWith({}));

      expect(card.textContent).not.toContain('Reboot now');
      expect(reboots).toEqual([]);
    },
  );

  it('shows why its helper refused, and does not ask for a reboot as if it had worked', () => {
    const { card } = renderCard(
      nodeWith({
        isRebootNeeded: true,
        problem: 'config.txt line 7 already sets BCM 17',
      }),
    );

    expect(card.querySelector('[role="alert"]')?.textContent).toContain(
      'config.txt line 7 already sets BCM 17',
    );
    expect(card.textContent).toContain('cannot change its boot settings');
    expect(card.textContent).not.toContain('Reboot needed');
  });

  it('offers no reboot until the boot settings are written, nor on a follower', () => {
    const { card, findButton, setInput } = renderCard(
      nodeWith({ isWriting: true }),
    );
    expect(card.textContent).toContain('Writing its boot settings');
    expect(findButton('Reboot')).toBeUndefined();

    setInput('node', nodeWith({}));
    expect(findButton('Reboot')).toBeDefined();

    setInput('isFollower', true);
    expect(findButton('Reboot')).toBeUndefined();
    expect(findButton('Edit board')).toBeUndefined();
  });

  it('waits while it reboots, then says how it went', () => {
    const { card, findButton, setInput } = renderCard(
      nodeWith({}, { lastReboot: reboot() }),
    );
    expect(card.textContent).toContain('Greenhouse is rebooting');
    expect(findButton('Reboot')).toBeUndefined();

    setInput(
      'node',
      nodeWith(
        {},
        { lastReboot: reboot({ outcome: NodeRebootOutcome.Rebooted }) },
      ),
    );
    expect(card.textContent).toContain('Last reboot from here: done');

    setInput(
      'node',
      nodeWith(
        {},
        {
          lastReboot: reboot({
            outcome: NodeRebootOutcome.Refused,
            reason: 'packages are being upgraded on it',
          }),
        },
      ),
    );
    expect(card.querySelector('.last--bad')?.textContent).toContain(
      'packages are being upgraded on it',
    );
  });

  it('names a bus that did not start after the reboot', () => {
    const { card } = renderCard(nodeWith({ missingBuses: [BoardBus.OneWire] }));

    expect(card.querySelector('[role="alert"]')?.textContent).toContain(
      '1-wire is turned on in config.txt, but it has not started',
    );
  });
});
