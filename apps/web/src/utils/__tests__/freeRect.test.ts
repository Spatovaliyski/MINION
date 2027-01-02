import { freeRect } from '../freeRect';

const box = (x: number, width = 100) => new DOMRect(x, 20, width, 200);

describe('freeRect', () => {
  const place = document.createElement('div');
  let cover: DOMRect | null = null;
  beforeEach(() => {
    document.elementFromPoint = (x, y) => (cover && x >= cover.left && x <= cover.right && y >= cover.top && y <= cover.bottom ? document.body : place);
  });
  afterEach(() => {
    cover = null;
    Reflect.deleteProperty(document, 'elementFromPoint');
  });

  it('should say where the element is', () => {
    place.getBoundingClientRect = () => box(10);
    expect(freeRect(place)).toEqual({ x: 10, y: 20, width: 100, height: 200 });
  });

  it('should be nothing while something lies over an edge of it', () => {
    place.getBoundingClientRect = () => box(10);
    cover = box(0, 20);
    expect(freeRect(place)).toBeNull();
  });

  it('should be nothing without a size', () => {
    place.getBoundingClientRect = () => box(10, 0);
    expect(freeRect(place)).toBeNull();
  });
});
