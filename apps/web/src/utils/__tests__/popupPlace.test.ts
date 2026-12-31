import { besidePlace, isScrolledAway, popupPlace } from 'utils/popupPlace';

const ROOM = { top: 40, right: 992, bottom: 592, left: 8 };
const SIZE = { width: 200, height: 100 };
const buttonAt = (left: number, top: number) => ({ left, top, right: left + 28, bottom: top + 28 });

describe('besidePlace', () => {
  const place = (left: number, top = 200, room = ROOM) => besidePlace(top, { left, top: 100, right: left + 200, bottom: 400 }, SIZE, room);

  it('should open at the right of the list, or at its left where only that has room', () => {
    expect(place(400)).toEqual({ top: 200, left: 604 });
    expect(place(780)).toEqual({ top: 200, left: 576 });
  });

  it('should stay in the window, over the list where it has to', () => {
    expect(place(400, 560).top).toBe(492);
    expect(place(100, 200, { ...ROOM, right: 367 }).left).toBe(167);
  });
});

describe('popupPlace', () => {
  it('should open below the button, in line with the edge it is asked for', () => {
    expect(popupPlace(buttonAt(400, 100), SIZE, ROOM, 'start')).toEqual({ top: 132, left: 400, isAbove: false });
    expect(popupPlace(buttonAt(400, 100), SIZE, ROOM, 'end')).toEqual({ top: 132, left: 228, isAbove: false });
  });

  it('should open above where there is no room below', () => {
    expect(popupPlace(buttonAt(400, 540), SIZE, ROOM, 'start')).toEqual({ top: 436, left: 400, isAbove: true });
  });

  it('should move back into the window at its sides', () => {
    expect(popupPlace(buttonAt(10, 100), SIZE, ROOM, 'end').left).toBe(8);
    expect(popupPlace(buttonAt(960, 100), SIZE, ROOM, 'start').left).toBe(792);
  });

  it('should lie over the button where neither side has room', () => {
    expect(popupPlace(buttonAt(400, 300), { width: 200, height: 400 }, ROOM, 'start')).toEqual({ top: 192, left: 400, isAbove: false });
  });

  it('should start at the top left where the window is too small', () => {
    expect(popupPlace(buttonAt(400, 300), { width: 2000, height: 2000 }, ROOM, 'end')).toMatchObject({ top: 40, left: 8 });
  });
});

describe('isScrolledAway', () => {
  it('should tell a button that can still be seen from one that is gone', () => {
    const scroller = { top: 0, right: 300, bottom: 200, left: 0 };

    expect(isScrolledAway(buttonAt(10, 190), scroller)).toBe(false);
    expect(isScrolledAway(buttonAt(10, 200), scroller)).toBe(true);
    expect(isScrolledAway(buttonAt(10, -28), scroller)).toBe(true);
  });
});
