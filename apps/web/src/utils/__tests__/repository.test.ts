import { folderNameOf } from 'utils/repository';

describe('folderNameOf', () => {
  it.each([
    ['https://github.com/owner/tea-shop.git', 'tea-shop'],
    ['https://example.com/group/tea-shop/', 'tea-shop'],
    ['git@github.com:owner/tea-shop.git', 'tea-shop'],
    ['nas:tea-shop', 'tea-shop'],
    ['', ''],
  ])('should name the folder of %j', (address, name) => {
    expect(folderNameOf(address)).toBe(name);
  });
});
