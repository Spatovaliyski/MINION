/*
 * What the team tools answer. The contracts leave its shape to the daemon, so these readers accept
 * the names it is likely to use, and say null when they find nothing.
 */
type Json = Record<string, unknown>;

const record = (value: unknown): Json => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {});
const text = (value: Json, ...names: string[]): string | null => {
  const found = names.map(name => value[name]).find(item => typeof item === 'string' && item !== '');
  return typeof found === 'string' ? found : null;
};
const list = (value: Json, ...names: string[]): unknown[] => {
  for (const name of names) if (Array.isArray(value[name])) return value[name];
  return [];
};

export interface BoardTask {
  id: string;
  title: string;
  state: string;
  headSha: string | null;
  isReport: boolean;
}
export interface Board {
  /** `models` is empty where the Manager doesn't choose. */
  roles: { name: string; title: string; models: string[]; /** It may not change files. */ onlyReports?: boolean }[];
  tasks: BoardTask[];
  /** Of workers, not answered yet. */
  questions: { id: string; body: string }[];
}

export const readBoard = (result: unknown): Board => {
  const board = record(result);
  return {
    roles: list(board, 'roles').flatMap(item => {
      const name = typeof item === 'string' ? item : text(record(item), 'name', 'role');
      const models = list(record(item), 'models').flatMap(model => (typeof model === 'string' ? model : (text(record(model), 'id') ?? [])));
      return name === null || name === 'lead' ? [] : [{ name, title: text(record(item), 'title') ?? name, models, ...(record(item).onlyReports === true && { onlyReports: true }) }];
    }),
    tasks: list(board, 'tasks').flatMap(item => {
      const task = record(item);
      const id = text(task, 'id', 'taskId');
      return id === null ? [] : [{ id, title: text(task, 'title') ?? '', state: text(task, 'state', 'status') ?? '', headSha: text(task, 'headSha'), isReport: 'endsIn' in task }];
    }),
    questions: list(board, 'questions', 'openQuestions').flatMap(item => {
      const question = record(item);
      const id = text(question, 'id', 'questionId');
      // Another role can be asked too, and answers by itself.
      const isMine = question.audience === 'lead' && typeof question.answer !== 'string';
      return id === null || !isMine ? [] : [{ id, body: text(question, 'body', 'question', 'text') ?? '' }];
    }),
  };
};

export const readStatus = (result: unknown): string | null => text(record(result), 'status');

export const readCreatedId = (result: unknown): string | null =>
  typeof result === 'string' ? result : (text(record(result), 'id', 'taskId') ?? text(record(record(result).task), 'id'));

export const readTask = (result: unknown): { title: string | null; brief: string | null; isReport: boolean } => {
  const outer = record(result);
  const task = 'task' in outer ? record(outer.task) : outer;
  return { title: text(task, 'title'), brief: text(task, 'brief'), isReport: 'endsIn' in task };
};

/** Null for a task that has none. */
export const readReport = (result: unknown): { id: string; text: string } | null => {
  const report = record(record(result).report);
  const id = text(report, 'id');
  return id === null ? null : { id, text: text(report, 'text') ?? '' };
};

export const readDiff = (result: unknown): { headSha: string | null; patch: string; files: string[] } => {
  const diff = record(result);
  const files = list(diff, 'files').flatMap(file => (typeof file === 'string' ? file : (text(record(file), 'path') ?? [])));
  return { headSha: text(diff, 'headSha', 'head', 'sha'), patch: text(diff, 'patch', 'diff') ?? '', files };
};
