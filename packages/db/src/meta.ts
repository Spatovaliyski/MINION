import type { Sql } from './sql.ts';

type MetaKey = 'epoch' | 'file' | 'replayFloor';

export const readMeta = (sql: Sql, key: MetaKey): string | undefined => sql.value<string>('SELECT value FROM meta WHERE key = @key', { key });
export const writeMeta = (sql: Sql, key: MetaKey, value: string): void => {
  sql.run('INSERT INTO meta (key, value) VALUES (@key, @value) ON CONFLICT (key) DO UPDATE SET value = excluded.value', { key, value });
};
