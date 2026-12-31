import { initialsOf } from '../initials';

describe('initialsOf', () => {
  it.each([
    ['orchestrator', 'OR'],
    ['minion-frame', 'MF'],
    ['ExtractorRPG', 'ER'],
    ['My old shop', 'MO'],
    ['.dotfiles', 'DO'],
    ['x', 'X'],
    ['---', ''],
  ])('should shorten %s to %s', (name, expected) => {
    expect(initialsOf(name)).toBe(expected);
  });
});
