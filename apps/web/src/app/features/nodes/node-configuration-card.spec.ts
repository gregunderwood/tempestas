import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { provideRouter } from '@angular/router';
import {
  NodeConfigurationOutcome,
  type Device,
  type Node,
  type NodeConfigurationRequest,
  type NodeConfigurationSend,
} from '@tempestas/domain';
import {
  NodeConfigurationCard,
  SHOWN_SEND_COUNT,
} from './node-configuration-card';
import {
  boardReport,
  configurableNode,
  configurationLine,
  configurationSend,
} from './node-configuration-fixtures';

const FOLLOWER_REASON =
  'This server is a follower; only the leader configures nodes.';

function renderCard(shown: Node) {
  TestBed.configureTestingModule({
    imports: [NodeConfigurationCard],
    providers: [provideZonelessChangeDetection(), provideRouter([])],
  });
  const fixture = TestBed.createComponent(NodeConfigurationCard);
  fixture.componentRef.setInput('node', shown);
  const confirmed: NodeConfigurationRequest[] = [];
  let sensorEdits = 0;
  let holdTimeEdits = 0;
  fixture.componentInstance.confirmed.subscribe((request) =>
    confirmed.push(request),
  );
  fixture.componentInstance.sensorEditRequested.subscribe(
    () => (sensorEdits += 1),
  );
  fixture.componentInstance.holdTimeEditRequested.subscribe(
    () => (holdTimeEdits += 1),
  );
  fixture.detectChanges();
  const card = fixture.nativeElement as HTMLElement;
  return {
    card,
    confirmed,
    countSensorEdits: () => sensorEdits,
    countHoldTimeEdits: () => holdTimeEdits,
    findButton(label: string): HTMLButtonElement | undefined {
      return [...card.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === label,
      );
    },
    render: () => fixture.detectChanges(),
    setInput(name: string, value: unknown) {
      fixture.componentRef.setInput(name, value);
      fixture.detectChanges();
    },
  };
}

describe('NodeConfigurationCard', () => {
  it('shows the sensor and each line with what it does while cut off', () => {
    const { card } = renderCard(configurableNode());

    expect(card.textContent).toContain('SCD4x');
    expect(card.textContent).toContain('Exhaust Fan');
    expect(card.textContent).toContain('BCM 20');
    expect(card.textContent).toContain('active-low');
    expect(card.textContent).toContain('off while cut off, held high');
  });

  it('asks before sending, then sends exactly what it showed', () => {
    const { card, confirmed, findButton, render } =
      renderCard(configurableNode());

    findButton('Send to agent')?.click();
    render();

    expect(confirmed).toEqual([]);
    expect(card.textContent).toContain('Claims BCM 20 (Exhaust Fan)');
    expect(card.textContent).toContain('Sets the sensor: SCD4x');

    findButton('Send')?.click();
    render();

    expect(confirmed).toEqual([
      {
        sensor: { kind: 'scd4x' },
        lines: [{ pin: 20, failsafe: 1 }],
        deadManS: null,
        boardSettings: null,
      },
    ]);
  });

  it('warns before a send that will not change the boot levels an older agent left', () => {
    const { card, findButton, render, setInput } = renderCard(
      configurableNode({ strandedBootLevels: [{ pin: 21, level: 1 }] }),
    );
    expect(card.textContent).not.toContain('keeps the boot levels it was');

    findButton('Send to agent')?.click();
    render();

    expect(card.textContent).toContain('keeps the boot levels it was');
    expect(card.textContent).toContain('BCM 21: still held high at every boot');

    setInput('node', configurableNode());
    expect(card.textContent).toContain('Send this to Greenhouse?');
    expect(card.textContent).not.toContain('keeps the boot levels it was');
  });

  it('warns that an active-low line runs while unclaimed, and that the agent restarts', () => {
    const { card, findButton, render } = renderCard(configurableNode());

    findButton('Send to agent')?.click();
    render();

    expect(card.textContent).toContain(
      'Exhaust Fan runs from power-on until the agent claims its pin',
    );
    expect(card.textContent).toContain('restarts the agent');
  });

  it('names the devices with rules off, which stay at their failsafe level', () => {
    const { card, findButton, render, setInput } =
      renderCard(configurableNode());
    setInput('devices', [
      { id: 'fan-id', name: 'Exhaust Fan', rulesEnabled: false } as Device,
      { id: 'heater-id', name: 'Heater', rulesEnabled: true } as Device,
    ]);

    findButton('Send to agent')?.click();
    render();

    expect(card.textContent).toContain(
      'Exhaust Fan has rules off, so the restart leaves it off until switched',
    );
  });

  it('says a rules-off load that runs while cut off is left on by the restart', () => {
    const { card, findButton, render, setInput } = renderCard(
      configurableNode({
        lines: [configurationLine({ isOnWhenCutOff: true, failsafe: 0 })],
      }),
    );
    setInput('devices', [
      { id: 'fan-id', name: 'Exhaust Fan', rulesEnabled: false } as Device,
    ]);

    findButton('Send to agent')?.click();
    render();

    expect(card.textContent).toContain(
      'Exhaust Fan has rules off, so the restart leaves it on until switched',
    );
  });

  it('drops the question when what it would send changes, so nothing unseen is sent', () => {
    const { card, confirmed, findButton, render, setInput } =
      renderCard(configurableNode());
    findButton('Send to agent')?.click();
    render();

    setInput(
      'node',
      configurableNode({
        lines: [configurationLine({ isOnWhenCutOff: true, failsafe: 0 })],
      }),
    );

    expect(findButton('Send')).toBeUndefined();
    expect(card.textContent).not.toContain('Claims BCM 20');
    expect(confirmed).toEqual([]);
  });

  it.each([
    [
      'the sensor changes',
      { sensor: { kind: 'scd4x' as const, altitudeM: 640 } },
      {},
    ],
    [
      'the send becomes blocked',
      { cannotSendBecause: '"taldain" is offline.' },
      {},
    ],
    ['the page moves to another node', {}, { id: 'patji-id' }],
    [
      'the node is already waiting on a send from elsewhere',
      {
        lastSend: configurationSend({
          outcome: NodeConfigurationOutcome.Sent,
          answeredAt: null,
        }),
      },
      {},
    ],
  ])(
    'drops the question when %s, and does not bring it back once that is undone',
    (_case, configuration, overrides) => {
      const { findButton, render, setInput } = renderCard(configurableNode());
      findButton('Send to agent')?.click();
      render();

      setInput('node', configurableNode(configuration, overrides));
      expect(findButton('Send')).toBeUndefined();

      setInput('node', configurableNode());
      expect(findButton('Send')).toBeUndefined();
      expect(findButton('Send to agent')).toBeDefined();
    },
  );

  it('names the lines a node on its fallback holds, and says their levels are not known', () => {
    const { card, findButton, render } = renderCard(
      configurableNode(
        { settingsProblem: 'could not start the saved settings sensor' },
        { capabilities: { gpio: { pins: [17, 20] } } } as Partial<Node>,
      ),
    );

    findButton('Send to agent')?.click();
    render();

    expect(card.textContent).toContain(
      'Releases BCM 17, which no device names now. The restart leaves it held at its old cut-off level, which is not known here',
    );
    expect(card.textContent).toContain('Claims BCM 20 (Exhaust Fan) again');
    expect(card.textContent).toContain(
      'runs settings this server did not send',
    );
  });

  it("says it cannot tell what changes on a node running another server's settings", () => {
    const { card, findButton, render } = renderCard(
      configurableNode({ runningRevision: 4 }),
    );

    findButton('Send to agent')?.click();
    render();

    expect(card.textContent).toContain(
      'Greenhouse runs settings this server did not send, so the levels its lines are held at now are not known here',
    );
  });

  it('says a released line is held at its old cut-off level, with nothing to switch it', () => {
    const { card, findButton, render } = renderCard(
      configurableNode({
        runningRevision: 1,
        runningSend: configurationSend({
          lines: [
            { pin: 17, failsafe: 0 },
            { pin: 20, failsafe: 1 },
          ],
        }),
      }),
    );

    findButton('Send to agent')?.click();
    render();

    expect(card.textContent).toContain(
      'Releases BCM 17, which no device names now. The restart leaves it held low, its old cut-off level, until the board restarts, then low',
    );
  });

  it('disables sending and says why when the server would refuse', () => {
    const { card, findButton } = renderCard(
      configurableNode({ cannotSendBecause: '"taldain" is offline.' }),
    );

    expect(findButton('Send to agent')?.disabled).toBe(true);
    expect(card.textContent).toContain('"taldain" is offline.');
  });

  it('is read-only on a follower, and says why', () => {
    const { card, findButton, setInput } = renderCard(
      configurableNode({ cannotSendBecause: FOLLOWER_REASON }),
    );
    setInput('isFollower', true);

    expect(findButton('Send to agent')).toBeUndefined();
    expect(findButton('Edit sensor')).toBeUndefined();
    expect(card.textContent).toContain(FOLLOWER_REASON);
  });

  it('asks the page to edit the sensor', () => {
    const { countSensorEdits, findButton } = renderCard(configurableNode());

    findButton('Edit sensor')?.click();

    expect(countSensorEdits()).toBe(1);
  });

  it('points at the devices page while a line has no cut-off choice', () => {
    const { card } = renderCard(
      configurableNode({
        lines: [configurationLine({ isOnWhenCutOff: null, failsafe: null })],
      }),
    );

    expect(card.textContent).toContain('cut-off choice not made');
    expect(card.querySelector('a[href="/devices"]')).not.toBeNull();
  });

  it('shows sending, then waiting for the answer, instead of the button', () => {
    const { card, findButton, setInput } = renderCard(configurableNode());

    setInput('isSending', true);
    expect(card.textContent).toContain('Sending…');
    expect(findButton('Send to agent')).toBeUndefined();

    setInput('isSending', false);
    setInput(
      'node',
      configurableNode({
        lastSend: configurationSend({
          outcome: NodeConfigurationOutcome.Sent,
          answeredAt: null,
        }),
      }),
    );
    expect(card.textContent).toContain('Waiting for Greenhouse to answer');
    expect(findButton('Send to agent')).toBeUndefined();
  });

  it('shows a refusal with its reason and each refused pin', () => {
    const refused = configurationSend({
      revision: 3,
      outcome: NodeConfigurationOutcome.Refused,
      reason: 'some pins could not be claimed',
      refusedPins: [{ pin: 4, reason: 'used by the 1-Wire bus' }],
    });
    const { card } = renderCard(configurableNode({ lastSend: refused }));

    expect(card.textContent).toContain('Revision 3: refused');
    expect(card.textContent).toContain('some pins could not be claimed');
    expect(card.textContent).toContain('BCM 4: used by the 1-Wire bus');
  });

  it('lists the newest sends and counts the rest', () => {
    const sends: NodeConfigurationSend[] = Array.from(
      { length: SHOWN_SEND_COUNT + 2 },
      (_unused, index) =>
        configurationSend({ id: `send-${index}`, revision: 10 - index }),
    );
    const { card, setInput } = renderCard(configurableNode());
    setInput('sends', sends);

    expect(card.querySelectorAll('.send')).toHaveLength(SHOWN_SEND_COUNT);
    expect(card.textContent).toContain('Revision 10: accepted');
    expect(card.textContent).toContain('And 2 earlier.');
  });

  describe('hold time', () => {
    const HEATER = configurationLine({
      deviceId: 'heater-id',
      deviceName: 'Heater',
      pin: 5,
      onLevel: 1,
      isOnWhenCutOff: true,
      failsafe: 1,
    });

    it('says the default is in force when nobody has chosen', () => {
      const { card, findButton } = renderCard(configurableNode());

      expect(card.textContent).toContain('holds each relay as it is for 30 s');
      expect(card.textContent).toContain('Nobody has chosen a time');
      expect(findButton('Set hold time')).toBeDefined();
    });

    it('asks the page to set it', () => {
      const { countHoldTimeEdits, findButton } = renderCard(configurableNode());

      findButton('Set hold time')?.click();

      expect(countHoldTimeEdits()).toBe(1);
    });

    it('never shows a chosen time as in force before the node reports it', () => {
      const { card } = renderCard(
        configurableNode({
          deadMan: { chosenS: 600, runningS: 30, isSettable: true },
        }),
      );

      expect(card.textContent).toContain('holds each relay as it is for 30 s');
      expect(card.textContent).not.toContain('as it is for 10 min');
      expect(card.textContent).toContain(
        '10 min is chosen here but not sent, so it is not in force.',
      );
    });

    it('confirms the old and new times and what each load then does, and sends it', () => {
      const { card, confirmed, findButton, render } = renderCard(
        configurableNode({
          lines: [HEATER, configurationLine()],
          deadMan: { chosenS: 600, runningS: 30, isSettable: true },
        }),
      );

      findButton('Send to agent')?.click();
      render();

      expect(card.querySelector('.confirm')?.textContent).toContain(
        'Holds each load as it is for 10 min after losing the server, instead of 30 s. Then Heater goes on, and Exhaust Fan goes off.',
      );
      expect(card.textContent).toContain(
        'every claimed line goes to its cut-off state for a few seconds',
      );

      findButton('Send')?.click();
      expect(confirmed[0].deadManS).toBe(600);
    });

    it('names only the time when the board already has its settings, and still sends both', () => {
      const boardSettings = { isI2cOn: true, oneWirePin: 17 };
      const { card, confirmed, findButton, render } = renderCard(
        configurableNode(
          {
            boardSettings,
            runningSend: configurationSend({ boardSettings }),
            deadMan: { chosenS: 600, runningS: 30, isSettable: true },
          },
          {
            board: boardReport({
              nextBootLevels: [{ pin: 20, level: 1 }],
              bootLevels: [{ pin: 20, level: 1 }],
            }),
          },
        ),
      );

      findButton('Send to agent')?.click();
      render();

      const question = card.querySelector('.confirm')?.textContent;
      expect(question).toContain('for 10 min after losing the server');
      expect(question).not.toContain('next reboot');
      expect(question).not.toContain('boot settings');

      findButton('Send')?.click();
      expect(confirmed[0]).toMatchObject({ deadManS: 600, boardSettings });
    });

    it('drops the question when the time changes under it', () => {
      const { findButton, render, setInput } = renderCard(configurableNode());
      findButton('Send to agent')?.click();
      render();

      setInput(
        'node',
        configurableNode({
          deadMan: { chosenS: 600, runningS: 30, isSettable: true },
        }),
      );

      expect(findButton('Send')).toBeUndefined();
    });

    it('says what an older agent will really do, and sends it no time', () => {
      const { card, confirmed, findButton, render } = renderCard(
        configurableNode({
          deadMan: { chosenS: 600, runningS: null, isSettable: false },
        }),
      );

      expect(card.textContent).toContain('holds each relay as it is for 30 s');
      expect(card.textContent).toContain('too old to take another time');
      expect(card.textContent).toContain('Update the agent');
      expect(card.textContent).toContain('10 min saved here is not used');
      expect(findButton('Set hold time')).toBeUndefined();

      findButton('Send to agent')?.click();
      render();
      expect(card.querySelector('.confirm')?.textContent).toContain(
        'The 10 min saved here is not used',
      );
      findButton('Send')?.click();
      expect(confirmed[0].deadManS).toBeNull();
    });

    it('cannot be set on a follower', () => {
      const { card, findButton, setInput } = renderCard(configurableNode());
      setInput('isFollower', true);

      expect(findButton('Set hold time')).toBeUndefined();
      expect(card.textContent).toContain('holds each relay as it is for 30 s');
    });

    it.each([null, 300])(
      'says only what the node reports on a follower, whose own choice of %s is not the leader’s',
      (chosenS) => {
        const { card, setInput } = renderCard(
          configurableNode({
            deadMan: { chosenS, runningS: 600, isSettable: true },
          }),
        );
        setInput('isFollower', true);

        const holdTime = card.querySelector('.hold-time')?.textContent;
        expect(holdTime).toContain('holds each relay as it is for 10 min');
        expect(holdTime).not.toContain('chosen');
      },
    );

    it('lists the time each send carried', () => {
      const { card, setInput } = renderCard(configurableNode());
      setInput('sends', [
        configurationSend({ id: 'send-2', revision: 2, deadManS: 600 }),
        configurationSend(),
      ]);

      const [newest, oldest] = card.querySelectorAll('.send');
      expect(newest.textContent).toContain('hold time 10 min');
      expect(oldest.textContent).toContain('hold time 30 s, the default');
    });

    it('shows what a node set by hand reports, and offers nothing to set', () => {
      const { card, findButton } = renderCard(
        configurableNode({
          takesConfig: false,
          deadMan: { chosenS: null, runningS: 600, isSettable: false },
        }),
      );

      expect(card.textContent).toContain(
        'holds each relay as it is for 10 min',
      );
      expect(findButton('Set hold time')).toBeUndefined();
    });

    it('claims no time for a node that reports none and is set on the agent itself', () => {
      const { card } = renderCard(
        configurableNode({
          takesConfig: false,
          deadMan: { chosenS: null, runningS: null, isSettable: false },
        }),
      );

      expect(card.textContent).not.toContain('holds each relay');
    });
  });

  it('says a node configured on the agent itself takes nothing from here', () => {
    const { card, findButton } = renderCard(
      configurableNode({ takesConfig: false }),
    );

    expect(card.textContent).toContain('set on the agent itself');
    expect(findButton('Send to agent')).toBeUndefined();
  });
});
