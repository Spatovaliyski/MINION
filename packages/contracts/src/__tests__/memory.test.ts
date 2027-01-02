import { describe, expect, it } from 'vitest';
import { noteSchema, noteTextSchema, NOTE_MAX_CHARS } from '../index.ts';

describe('notes', () => {
  const agent = { by: 'agent', role: 'Developer', projectId: 'p1', taskId: null } as const;
  const note = { id: 'n1', projectId: null, text: 'x', author: agent, pinned: false, approved: false, createdAt: 1, updatedAt: 1, files: [], isOutdated: false, usedAt: 1, retiredAt: null };

  it('waits for approval only when an agent proposes it for all projects', () => {
    const valid = (more: object) => noteSchema.safeParse({ ...note, ...more }).success;
    expect(valid({})).toBe(true);
    expect(valid({ projectId: 'p1' })).toBe(false);
    expect(valid({ author: { by: 'owner' } })).toBe(false);
    expect(valid({ projectId: 'p1', approved: true })).toBe(true);
    expect(valid({ projectId: 'p1', author: { ...agent, machineId: 'mac' } })).toBe(true);
  });

  it('is neither blank nor endless', () => {
    expect(noteTextSchema.safeParse(' \n').success).toBe(false);
    expect(noteTextSchema.safeParse('x'.repeat(NOTE_MAX_CHARS + 1)).success).toBe(false);
  });
});
