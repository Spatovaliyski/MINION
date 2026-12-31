import { ERROR_STATUS } from '@orc/contracts';
import { i18n } from 'i18n';
import { role } from '../../testing/fixtures';
import { leadNaming } from 'utils/roleChats';

describe('English strings', () => {
  it.each([...Object.keys(ERROR_STATUS), 'offline', 'unknown'])('should have a message for the %s error', code => {
    expect(i18n.exists(`errors.code.${code}`)).toBe(true);
  });

  it.each(['unauthorized', 'forbidden', 'conflict', 'offline'])('should word %s specifically', code => {
    expect(i18n.exists(`errors.specific.${code}`)).toBe(true);
  });

  it('should call the Manager by its own name once it has one', () => {
    const ask = (title: string, key = 'composer.ask.lead') => i18n.t(key, leadNaming([role({ title })], i18n.t));

    expect(ask('Manager')).toBe('Ask the Manager');
    expect(ask('PonyTail123')).toBe('Ask PonyTail123');
    // A text that doesn't mention it has no second wording.
    expect(ask('PonyTail123', 'composer.placeholder_worker')).toBe('Write to this agent');
  });

  it('should fill in values', () => {
    expect(i18n.t('usage.used', { pct: 39 })).toBe('39% used');
  });
});

describe('strings used in the code', () => {
  const sources = import.meta.glob<string>(['../../**/*.tsx', '../../hooks/*.ts', '!../../**/__tests__/**'], { eager: true, query: '?raw', import: 'default' });
  const areas = Object.keys(i18n.getResourceBundle('en', 'translation') as object);
  // Any literal that looks like a key, so the ones kept in tables count too.
  const literal = new RegExp(`['"\`]((?:${areas.join('|')})\\.[a-zA-Z_.]+)(\\$\\{)?`, 'g');
  const keys = Object.entries(sources).flatMap(([file, text]) =>
    [...text.matchAll(literal)].filter(match => !match[2]).map(match => [match[1]!, file] as const),
  );

  it('should find keys to check', () => {
    expect(keys.length).toBeGreaterThan(50);
  });

  it('should all have a text', () => {
    expect(keys.filter(([key]) => !i18n.exists(key) && !i18n.exists(key, { count: 2 }))).toEqual([]);
  });
});
