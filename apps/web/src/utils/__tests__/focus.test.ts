import { focusIfLost } from '../focus';

afterEach(() => {
  document.body.replaceChildren();
});

describe('focusIfLost', () => {
  it('should move a lost focus, and leave one that is somewhere', () => {
    const [first, second] = [document.createElement('button'), document.createElement('button')];
    document.body.append(first, second);

    focusIfLost(first);
    expect(document.activeElement).toBe(first);
    focusIfLost(second);
    expect(document.activeElement).toBe(first);
  });
});
