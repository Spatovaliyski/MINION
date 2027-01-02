import { DIRECT_ROLE, REVIEWER_ROLE, tokenGroupSchema, type GroupUsage, type Id, type ProjectUsage, type TokenGroup, type TokenUse } from '@orc/contracts';
import { jsonList, type Sql } from './sql.ts';

/** More than one line of a wide window holds. */
const TITLE_LENGTH = 200;

type Row = TokenUse & { goalId: Id | null; group: TokenGroup; turns: number; unreported: number };

const add = (sum: GroupUsage | undefined, { goalId: _, group, turns, unreported, ...usage }: Row): GroupUsage => ({
  group,
  turns: (sum?.turns ?? 0) + turns,
  unreported: (sum?.unreported ?? 0) + unreported,
  usage: {
    inputTokens: (sum?.usage.inputTokens ?? 0) + usage.inputTokens,
    cachedTokens: (sum?.usage.cachedTokens ?? 0) + usage.cachedTokens,
    cacheWriteTokens: (sum?.usage.cacheWriteTokens ?? 0) + usage.cacheWriteTokens,
    outputTokens: (sum?.usage.outputTokens ?? 0) + usage.outputTokens,
  },
});

/** One entry for each group that has a turn, in the order of the schema. */
const groupsOf = (rows: readonly Row[]): GroupUsage[] =>
  tokenGroupSchema.options.flatMap(group => {
    const sum = rows.filter(row => row.group === group).reduce<GroupUsage | undefined>(add, undefined);
    return sum ? [sum] : [];
  });

/** See `Reader.projectUsage`. */
export const readProjectUsage = (sql: Sql, projectId: Id): ProjectUsage => {
  // `count` of a column leaves out its NULLs, so a turn without numbers is counted as such and never as 0.
  const rows = sql.all<Row>(
    `SELECT r.goal_id AS goalId,
       CASE WHEN s.task_id IS NOT NULL THEN 'worker' WHEN s.role = '${DIRECT_ROLE}' THEN 'direct' WHEN s.role = '${REVIEWER_ROLE}' THEN 'review' WHEN s.role <> 'lead' THEN 'adviser' WHEN r.review THEN 'review' ELSE 'lead' END AS "group",
       count(*) AS turns, count(*) - count(r.input_tokens) AS unreported,
       coalesce(sum(r.input_tokens), 0) AS inputTokens, coalesce(sum(r.cached_tokens), 0) AS cachedTokens,
       coalesce(sum(r.cache_write_tokens), 0) AS cacheWriteTokens, coalesce(sum(r.output_tokens), 0) AS outputTokens
     FROM sessions s JOIN turns r ON r.session_id = s.id AND r.state <> 'running'
     WHERE s.project_id = @projectId
     GROUP BY 1, 2`,
    { projectId },
  );
  const goals = sql.all<{ messageId: Id; title: string }>(
    `SELECT id AS messageId, substr(body, 1, @length) AS title FROM messages
     WHERE id IN (SELECT value FROM json_each(@ids)) ORDER BY rowid DESC`,
    { ids: jsonList(rows.flatMap(({ goalId }) => (goalId === null ? [] : [goalId]))), length: TITLE_LENGTH },
  );
  return { groups: groupsOf(rows), goals: goals.map(goal => ({ ...goal, groups: groupsOf(rows.filter(row => row.goalId === goal.messageId)) })) };
};
