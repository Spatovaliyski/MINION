import { describe, expect, it } from 'vitest';
import { MANUAL_TASK, notesTask, routes, TASK_BRIEF_MAX_CHARS } from '../index.ts';

const accepted = (fill: object) => routes.createTask.body!.safeParse({ ...fill, role: 'developer' }).success;

describe('the tasks for a manual', () => {
  it('can be sent as they are', () => {
    expect(accepted(MANUAL_TASK)).toBe(true);
    expect(accepted(notesTask(['Port 0 in tests.']))).toBe(true);
  });

  it('hold every note, and leave most of the room to them', () => {
    const { brief } = notesTask(['Port 0 in tests. ', 'Prices are in cents.']);

    expect(brief).toMatch(/Note 1: Port 0 in tests\.\n\nNote 2: Prices are in cents\.$/);
    expect(notesTask([]).brief.length).toBeLessThan(TASK_BRIEF_MAX_CHARS / 5);
  });
});
