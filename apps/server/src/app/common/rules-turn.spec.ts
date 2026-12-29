import { RulesTurn } from './rules-turn';

describe('RulesTurn', () => {
  it('starts a task only once the one before it has finished', async () => {
    const turn = new RulesTurn();
    const steps: string[] = [];
    let finishFirst: () => void = () => undefined;
    const first = turn.run(async () => {
      steps.push('first starts');
      await new Promise<void>((resolve) => (finishFirst = resolve));
      steps.push('first ends');
    });
    const second = turn.run(async () => {
      steps.push('second starts');
    });
    await vi.waitFor(() => expect(steps).toEqual(['first starts']));

    finishFirst();
    await Promise.all([first, second]);

    expect(steps).toEqual(['first starts', 'first ends', 'second starts']);
  });

  it('passes a failure to its caller and still runs the next task', async () => {
    const turn = new RulesTurn();
    const failure = new Error('database gone');

    await expect(turn.run(() => Promise.reject(failure))).rejects.toBe(failure);
    await expect(turn.run(async () => 'ran')).resolves.toBe('ran');
  });
});
