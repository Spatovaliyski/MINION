import { titleFrom } from '../taskTitle';

it.each([
  ['Add a search field', 'Add a search field'],
  ['\n  Add a search field  \nIt finds tea.', 'Add a search field'],
  ['## Search\nIt finds tea.', 'Search'],
  ['- Add a search field\n- Fix the header', 'Add a search field'],
  ['#', '#'],
  [' \n ', ''],
])('should make a title of %j', (brief, title) => {
  expect(titleFrom(brief)).toBe(title);
});

it('should cut a long line after a word, and one without words anywhere', () => {
  expect(titleFrom('word '.repeat(50))).toBe(`${'word '.repeat(15).trim()}…`);
  expect([...titleFrom('🍵'.repeat(200))]).toEqual([...'🍵'.repeat(79), '…']);
});
