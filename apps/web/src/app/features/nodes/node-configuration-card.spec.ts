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
import { NodeConfigurationCard, SHOWN_SENDS } from './node-configuration-card';
import {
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
  fixture.componentInstance.confirmed.subscribe((request) =>
    confirmed.push(request),
  );
  fixture.componentInstance.sensorEditRequested.subscribe(
    () => (sensorEdits += 1),
  );
  fixture.detectChanges();
  const card = fixture.nativeElement as HTMLElement;
  return {
    card,
    confirmed,
    countSensorEdits: () => sensorEdits,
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

    findButton('Send to node')?.click();
    render();

    expect(confirmed).toEqual([]);
    expect(card.textContent).toContain('Claims pin 20 (Exhaust Fan)');
    expect(card.textContent).toContain('Sets the sensor: SCD4x');

    findButton('Send')?.click();
    render();

    expect(confirmed).toEqual([
      { sensor: { kind: 'scd4x' }, lines: [{ pin: 20, failsafe: 1 }] },
    ]);
  });

  it('warns that an active-low line runs while unclaimed, and that the agent restarts', () => {
    const { card, findButton, render } = renderCard(configurableNode());

    findButton('Send to node')?.click();
    render();

    expect(card.textContent).toContain(
      'Exhaust Fan is active-low on a pin that rests low at power-on, so the relay runs from power-on until the agent claims the pin',
    );
    expect(card.textContent).toContain('restarts the agent');
  });

  it('names the devices with rules off, which stay at their failsafe level', () => {
    const { card, findButton, render, setInput } =
      renderCard(configurableNode());
    setInput('devices', [
      { name: 'Exhaust Fan', rulesEnabled: false } as Device,
      { name: 'Heater', rulesEnabled: true } as Device,
    ]);

    findButton('Send to node')?.click();
    render();

    expect(card.textContent).toContain(
      'Exhaust Fan has rules off, so it stays there until switched',
    );
  });

  it('drops the question when what it would send changes, so nothing unseen is sent', () => {
    const { card, confirmed, findButton, render, setInput } =
      renderCard(configurableNode());
    findButton('Send to node')?.click();
    render();

    setInput(
      'node',
      configurableNode({
        lines: [configurationLine({ isOnWhenCutOff: true, failsafe: 0 })],
      }),
    );

    expect(findButton('Send')).toBeUndefined();
    expect(card.textContent).not.toContain('Claims pin 20');
    expect(confirmed).toEqual([]);
  });

  it('disables sending and says why when the server would refuse', () => {
    const { card, findButton } = renderCard(
      configurableNode({ cannotSendBecause: '"taldain" is offline.' }),
    );

    expect(findButton('Send to node')?.disabled).toBe(true);
    expect(card.textContent).toContain('"taldain" is offline.');
  });

  it('is read-only on a follower, and says why', () => {
    const { card, findButton, setInput } = renderCard(
      configurableNode({ cannotSendBecause: FOLLOWER_REASON }),
    );
    setInput('isFollower', true);

    expect(findButton('Send to node')).toBeUndefined();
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
    expect(findButton('Send to node')).toBeUndefined();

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
    expect(findButton('Send to node')).toBeUndefined();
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
    expect(card.textContent).toContain('Pin 4: used by the 1-Wire bus');
  });

  it('lists the newest sends and counts the rest', () => {
    const sends: NodeConfigurationSend[] = Array.from(
      { length: SHOWN_SENDS + 2 },
      (_unused, index) =>
        configurationSend({ id: `send-${index}`, revision: 10 - index }),
    );
    const { card, setInput } = renderCard(configurableNode());
    setInput('sends', sends);

    expect(card.querySelectorAll('.send')).toHaveLength(SHOWN_SENDS);
    expect(card.textContent).toContain('Revision 10: accepted');
    expect(card.textContent).toContain('And 2 earlier.');
  });

  it('says a node configured on the node itself takes nothing from here', () => {
    const { card, findButton } = renderCard(
      configurableNode({ takesConfig: false }),
    );

    expect(card.textContent).toContain('set on the node itself');
    expect(findButton('Send to node')).toBeUndefined();
  });
});
