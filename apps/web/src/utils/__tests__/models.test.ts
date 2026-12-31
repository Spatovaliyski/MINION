import { account, model } from 'testing/fixtures';
import { autoModels, splitModels } from 'utils/models';

const models = [model('opus', 'Opus 5.6'), model('opus-old', 'Opus 5.5', { isOlder: true })];
const names = (list: { name: string }[]) => list.map(({ name }) => name);

it('should set older models apart', () => {
  const { latest, older } = splitModels(models);

  expect([names(latest), names(older)]).toEqual([['Opus 5.6'], ['Opus 5.5']]);
});

it('should still know which are older among those a task can name', () => {
  const { latest, older } = splitModels(autoModels([{ accountId: 'a1', rank: 0, model: 'auto' }], [account({ models })]).models);

  expect([names(latest), names(older)]).toEqual([['Opus 5.6'], ['Opus 5.5']]);
});
