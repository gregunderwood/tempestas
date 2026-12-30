import { NodeConfigurationOutcome } from '@tempestas/domain';
import {
  describeHoldTimeInForce,
  describeHoldTimeNote,
  describeHoldTimeSend,
  formatHoldTime,
  readHoldTimeChoice,
  splitHoldTime,
} from './hold-time-words';
import {
  configurationLine,
  configurationSend,
  configurationSummary,
} from './node-configuration-fixtures';

describe('formatHoldTime', () => {
  it.each([
    [30, '30 s'],
    [45.5, '45.5 s'],
    [59.99, '1 min'],
    [90, '1 min 30 s'],
    [100.1, '1 min 40.1 s'],
    [600, '10 min'],
  ])('writes %s s as %s', (seconds, expected) => {
    expect(formatHoldTime(seconds)).toBe(expected);
  });
});

describe('readHoldTimeChoice', () => {
  it.each([
    [{ minutes: 10, seconds: null }, 600],
    [{ minutes: null, seconds: 30 }, 30],
    [{ minutes: 1, seconds: 30 }, 90],
    [{ minutes: 15, seconds: 0 }, 900],
    [{ minutes: null, seconds: null }, null],
  ])('reads %j as %s s', (parts, deadManS) => {
    expect(readHoldTimeChoice(parts)).toEqual({ deadManS });
  });

  it.each([
    { minutes: 0, seconds: 29 },
    { minutes: 15, seconds: 1 },
    { minutes: 2, seconds: -30 },
    { minutes: 1, seconds: 0.5 },
    { minutes: 0, seconds: 0 },
  ])('refuses %j, naming the bounds', (parts) => {
    expect(readHoldTimeChoice(parts)).toEqual({
      problem: 'Choose from 30 s to 15 min, in whole seconds.',
    });
  });

  it('opens on the time already chosen', () => {
    expect(splitHoldTime(630)).toEqual({ minutes: 10, seconds: 30 });
    expect(splitHoldTime(null)).toEqual({ minutes: null, seconds: null });
  });
});

describe('describeHoldTimeNote', () => {
  const deadMan = { chosenS: 600, runningS: 30, isSettable: true };

  it.each([NodeConfigurationOutcome.Sent, NodeConfigurationOutcome.Accepted])(
    'says a time that was %s waits for the node to report it',
    (outcome) => {
      const summary = configurationSummary({
        deadMan,
        lastSend: configurationSend({ deadManS: 600, outcome }),
      });

      expect(describeHoldTimeNote(summary)).toBe(
        '10 min was sent, and is not in force until the agent reports it.',
      );
    },
  );

  it.each([
    [
      NodeConfigurationOutcome.Refused,
      '10 min was sent and the agent refused it, so it is not in force.',
    ],
    [
      NodeConfigurationOutcome.NoAnswer,
      '10 min was sent and the agent did not answer, so it is not in force until the agent reports it.',
    ],
  ])('says what became of a send that ended in %s', (outcome, expected) => {
    const summary = configurationSummary({
      deadMan,
      lastSend: configurationSend({ deadManS: 600, outcome }),
    });

    expect(describeHoldTimeNote(summary)).toBe(expected);
  });

  it('says a time chosen since the last send is not sent', () => {
    const summary = configurationSummary({
      deadMan,
      lastSend: configurationSend({ deadManS: 300 }),
    });

    expect(describeHoldTimeNote(summary)).toBe(
      '10 min is chosen here but not sent, so it is not in force.',
    );
  });

  it('says the next send brings back the default when no time is chosen here', () => {
    const summary = configurationSummary({
      deadMan: { chosenS: null, runningS: 600, isSettable: true },
    });

    expect(describeHoldTimeInForce(summary)).toContain('10 min');
    expect(describeHoldTimeNote(summary)).toBe(
      'No time is chosen here, so the next send puts it back to the default of 30 s.',
    );
  });

  it('adds nothing once the node reports the chosen time', () => {
    const summary = configurationSummary({
      deadMan: { ...deadMan, runningS: 600 },
    });

    expect(describeHoldTimeNote(summary)).toBeNull();
  });

  it('claims nothing before the node has reported', () => {
    const summary = configurationSummary({
      deadMan: { chosenS: null, runningS: null, isSettable: true },
    });

    expect(describeHoldTimeInForce(summary)).toBeNull();
    expect(describeHoldTimeNote(summary)).toBeNull();
  });
});

describe('describeHoldTimeSend', () => {
  it('names an unchanged time, and both loads that go on', () => {
    const summary = configurationSummary({
      lines: [
        configurationLine({ deviceName: 'Heater', isOnWhenCutOff: true }),
        configurationLine({ deviceName: 'Heat tape', isOnWhenCutOff: true }),
      ],
      deadMan: { chosenS: 600, runningS: 600, isSettable: true },
    });

    expect(describeHoldTimeSend(summary)).toBe(
      'Still holds each load as it is for 10 min after losing the server. Then Heater and Heat tape go on.',
    );
  });

  it('says nothing for a node with no lines and no change', () => {
    expect(
      describeHoldTimeSend(configurationSummary({ lines: [] })),
    ).toBeNull();
  });
});
