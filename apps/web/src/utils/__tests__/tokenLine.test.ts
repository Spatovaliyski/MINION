import { tokenLine } from '../tokenLine';

const none = { inputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0 };

it('should add up everything that was read and written, and name the reused part', () => {
  expect(tokenLine({ inputTokens: 2000, cachedTokens: 41_000, cacheWriteTokens: 4000, outputTokens: 1000 })).toEqual({
    key: 'taskPanel.usage.reused',
    values: { total: '48,000', reused: '41,000' },
  });
});

it('should not mention reuse where there was none', () => {
  expect(tokenLine({ ...none, inputTokens: 900 })).toMatchObject({ key: 'taskPanel.usage.total', values: { total: '900' } });
});

it.each([null, none])('should say nothing while nothing is known: %j', usage => {
  expect(tokenLine(usage)).toBeNull();
});
