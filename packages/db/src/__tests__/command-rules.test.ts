import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { commandRuleSchema, type CommandRule, type RememberedCommand } from '@orc/contracts';
import { codeOf, newProject, NOW, open, seed, seeded, tempDir } from './fixture.ts';

const same: RememberedCommand = { shell: 'bash', folder: 'apps/web', command: 'npm test' };
const rule = (id: string, more: Partial<CommandRule> = {}): CommandRule => ({ id, projectId: 'p1', ...same, createdAt: NOW, ...more });

describe('command rules', () => {
  it('allows only what is the same in every part', () => {
    const store = seeded();
    store.tx(w => {
      w.createProject(newProject('p2'));
      w.addCommandRule(rule('r1'));
    });
    const allowed = (more: Partial<RememberedCommand>, projectId = 'p1') => store.read.isCommandAllowed(projectId, { ...same, ...more });
    expect(allowed({})).toBe(true);
    for (const command of ['npm  test', 'npm test ', 'NPM test', 'npm', 'npm test -- -u', 'npm%', '']) expect(allowed({ command }), command).toBe(false);
    expect(allowed({ shell: 'powershell' })).toBe(false);
    for (const folder of ['', 'apps', 'Apps/web']) expect(allowed({ folder }), folder).toBe(false);
    expect(allowed({}, 'p2')).toBe(false);
  });

  it('lists the newest first and keeps the first of two that are the same', () => {
    const store = seeded();
    store.tx(w => {
      w.addCommandRule(rule('r1'));
      w.addCommandRule(rule('r2', { command: 'npm run build' }));
      w.addCommandRule(rule('r3', { createdAt: NOW + 1 }));
      w.addCommandRule(rule('r4', { folder: '', createdAt: NOW + 2 }));
    });
    const rules = store.read.commandRules('p1');
    expect(rules.map(({ id }) => id)).toEqual(['r4', 'r2', 'r1']);
    expect(commandRuleSchema.parse(rules[2])).toEqual(rule('r1'));
  });

  it('forgets a deleted one', () => {
    const store = seeded();
    store.tx(w => w.addCommandRule(rule('r1')));
    store.tx(w => w.deleteCommandRule('r1'));
    expect(store.read.isCommandAllowed('p1', same)).toBe(false);
    expect(codeOf(() => store.tx(w => w.deleteCommandRule('r1')))).toBe('not_found');
  });

  it('do not come back with a project that was removed', () => {
    const store = seeded();
    store.tx(w => {
      w.addCommandRule(rule('r1'));
      w.archiveProject('p1', NOW);
    });
    expect(store.read.commandRules('p1')).toEqual([]);
    expect(codeOf(() => store.tx(w => w.addCommandRule(rule('r2'))))).toBe('not_found');
    store.tx(w => w.createProject(newProject()));
    expect(store.read.isCommandAllowed('p1', same)).toBe(false);
  });

  it('survive a restart, and go with a project that is deleted', () => {
    const path = join(tempDir(), 'test.db');
    const store = open(path);
    seed(store);
    store.tx(w => w.addCommandRule(rule('r1')));
    store.close();
    const again = open(path);
    expect(again.read.isCommandAllowed('p1', same)).toBe(true);
    again.close();

    const db = new Database(path);
    try {
      db.exec("DELETE FROM projects WHERE id = 'p1'");
      expect(db.prepare('SELECT count(*) FROM command_rules').pluck().get()).toBe(0);
    } finally {
      db.close();
    }
  });
});
