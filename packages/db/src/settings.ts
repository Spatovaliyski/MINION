import { DEFAULT_SETTINGS, OrcError, settingsSchema, type Settings, type SettingsPatch } from '@orc/contracts';
import type { Sql } from './sql.ts';

// Only what was saved is stored, so a default that changes in a later version reaches everyone
// who never touched that setting.

const readPart = <K extends keyof SettingsPatch>(sql: Sql, key: K): NonNullable<SettingsPatch[K]> =>
  JSON.parse(sql.value<string>('SELECT value FROM settings WHERE key = @key', { key }) ?? '{}');

/** JSON leaves out undefined, which must mean "not named" and never overwrite a value. */
const named = <T>(patch: T): T => JSON.parse(JSON.stringify(patch));

const complete = ({ general, machine }: SettingsPatch): Settings => ({
  general: { ...DEFAULT_SETTINGS.general, ...general },
  machine: {
    ...DEFAULT_SETTINGS.machine,
    ...machine,
    programs: { ...DEFAULT_SETTINGS.machine.programs, ...machine?.programs },
  },
});

export const readSettings = (sql: Sql): Settings => complete({ general: readPart(sql, 'general'), machine: readPart(sql, 'machine') });

export const writeSettings = (sql: Sql, patch: SettingsPatch): void => {
  const change = named(patch);
  const before = readPart(sql, 'machine');
  const general = { ...readPart(sql, 'general'), ...change.general };
  const machine = { ...before, ...change.machine, programs: { ...before.programs, ...change.machine?.programs } };

  const checked = settingsSchema.safeParse(complete({ general, machine }));
  if (!checked.success) throw new OrcError('invalid', 'These settings are not valid', checked.error.issues);

  for (const [key, value] of Object.entries({ general, machine })) {
    sql.run('INSERT INTO settings (key, value) VALUES (@key, @value) ON CONFLICT (key) DO UPDATE SET value = excluded.value', {
      key,
      value: JSON.stringify(value),
    });
  }
};
