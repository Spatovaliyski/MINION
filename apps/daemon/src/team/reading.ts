import { OrcError, type DiffPage, type Id, type Reader } from '@orc/contracts';

/** More turns than can review at once. The oldest go. */
const MAX_TURNS = 50;

/** How much of a change a fresh review has read. In memory: its turn doesn't outlive the app either. */
export const createReading = () => {
  /** By turn: the commit, and where the next page begins. Null once all of it was given out. */
  const turns = new Map<Id, { headSha: string; next: string | null }>();

  return {
    /** A page of the whole change, without a path or an earlier commit to start from. Only in order, because a cursor can be guessed. */
    saw: (turnId: Id, { headSha, nextCursor }: Pick<DiffPage, 'headSha' | 'nextCursor'>, cursor: string | null): void => {
      const before = turns.get(turnId);
      if (cursor !== null && (before?.headSha !== headSha || before.next !== cursor)) return;
      // Reading the first page again takes nothing back.
      if (cursor === null && before?.headSha === headSha && before.next === null) return;
      turns.delete(turnId);
      turns.set(turnId, { headSha, next: nextCursor });
      if (turns.size > MAX_TURNS) turns.delete(turns.keys().next().value as Id);
    },
    needAll: (read: Reader, turnId: Id): void => {
      const task = read.turnMessages(turnId).flatMap(({ taskId }) => (taskId === null ? [] : (read.task(taskId) ?? [])))[0];
      if (!task) return;
      const seen = turns.get(turnId);
      if (seen?.headSha === task.headSha && seen.next === null) return;
      const where = seen?.headSha === task.headSha ? `go on with get_diff and the cursor "${seen.next}"` : 'read it with get_diff, without "path" and "since"';
      throw new OrcError('rule_broken', `You have not read the whole change, and nobody else does. First ${where}. If you can't read all of it, answer "unsure"`);
    },
  };
};
