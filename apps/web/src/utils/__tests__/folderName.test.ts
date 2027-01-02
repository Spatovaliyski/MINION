import { endOfPath, shortBranch } from '../folderName';

describe('endOfPath', () => {
  it.each([
    ['C:\\Users\\someone\\.minion\\worktrees\\5b8e44c19f03', '…/5b8e44c19f03'],
    ['/code/shop', '…/shop'],
    ['/code', '/code'],
  ])('should shorten %s', (path, short) => expect(endOfPath(path)).toBe(short));
});

describe('shortBranch', () => {
  it('should leave the title of a branch of MINION, and any other branch as it is', () => {
    expect(shortBranch('minion/2622afd9-8eb6-4532-a583-781bb8c68bd5-build-the-form')).toBe('build-the-form');
    expect(shortBranch('feature/login')).toBe('feature/login');
  });
});
