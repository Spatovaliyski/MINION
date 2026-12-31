import { connector } from '../connectors';

const manager = { left: 100, top: 0, width: 200, height: 100 };
const draw = (box: { left: number; top: number }) => connector(manager, { ...box, width: 100, height: 80 }, 140, { row: 40, column: 16 });

describe('connector', () => {
  it('should go straight down to a card right below the Manager', () => {
    expect(draw({ left: 150, top: 140 })).toBe('M 200 100 L 200 140');
  });

  it('should turn halfway in the gap above the first row', () => {
    expect(draw({ left: 0, top: 140 })).toBe('M 200 100 L 200 120 L 50 120 L 50 140');
  });

  it('should pass beside the first row to reach a card in the second', () => {
    expect(draw({ left: 260, top: 260 })).toBe('M 200 100 L 200 120 L 252 120 L 252 240 L 310 240 L 310 260');
  });

  it('should stay between the cards to reach one at the left in the second row', () => {
    expect(draw({ left: 0, top: 260 })).toBe('M 200 100 L 200 120 L 108 120 L 108 240 L 50 240 L 50 260');
  });

  it('should pass at the left of a card right below in the second row', () => {
    expect(draw({ left: 149.5, top: 260 })).toBe('M 200 100 L 200 120 L 141.5 120 L 141.5 240 L 199.5 240 L 199.5 260');
  });
});
