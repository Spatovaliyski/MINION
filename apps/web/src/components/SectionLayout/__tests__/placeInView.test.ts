import { placeInView } from '../placeInView';

const view = { top: 100, bottom: 700 };
const at = (tops: number[], o: Partial<placeInView.Args> = {}) => placeInView({ tops, view, isAtEnd: false, chosen: -1, ...o });

describe('placeInView', () => {
  it.each([
    ['the first, before any title has reached the top', [300, 600, 900], 0],
    ['the last one whose title has', [-400, 150, 500], 1],
    ['the one before, while the next title is further down', [-400, 120, 200], 1],
  ])('should pick %s', (_, tops, index) => {
    expect(at(tops)).toBe(index);
  });

  it('should pick the last one at the end, where its title can’t reach the top', () => {
    expect(at([-400, 200, 500], { isAtEnd: true })).toBe(2);
  });

  it('should keep the chosen one at the end only while its title shows', () => {
    expect(at([-400, 200, 500], { isAtEnd: true, chosen: 1 })).toBe(1);
    expect(at([-400, 200, 500], { isAtEnd: true, chosen: 0 })).toBe(2);
  });
});
