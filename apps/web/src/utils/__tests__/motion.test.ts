import { applyMotion, storedMotion, storeMotion } from '../motion';

afterEach(() => window.localStorage.clear());

describe('motion', () => {
  it('should follow the computer until something is chosen, and ignore what it does not know', () => {
    expect(storedMotion()).toBe('system');
    window.localStorage.setItem('minion.motion', 'wild');
    expect(storedMotion()).toBe('system');
  });

  it('should keep the choice and put it where the styles read it', () => {
    storeMotion('off');
    applyMotion(storedMotion());
    expect(document.documentElement.dataset.motion).toBe('off');
  });
});
