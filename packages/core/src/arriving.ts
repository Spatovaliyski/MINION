import { handoverRowSchema, isTaskOver, LEAD_ROLE, MAX_NOTES, OrcError, roleOf, taskIdOf, type HandoverRow, type Id, type Sender, type Sha } from '@orc/contracts';

/**
 * Whether the rows of a project belong together. They come from a computer that may be in the wrong hands, and some of them later become
 * names of folders and branches, or decide what runs. One that doesn't fit refuses all of them: an honest main sends none.
 */

/** Only what this app makes itself. Anything else could be the beginning of another id, or a name that Windows keeps to itself. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const MAX_ROLES = 200;
const SHOWN: ReadonlySet<string> = new Set(['message.created', 'question.created', 'turn.started', 'turn.text', 'turn.tool']);
const ORDER: readonly HandoverRow['row'][] = ['project', 'role', 'task', 'session', 'turn', 'message', 'question', 'hold', 'gate_run', 'role_chat', 'note', 'picture', 'event'];

export interface RowCheckOptions {
  projectId: Id;
  baseBranch: string;
  /** Whether a task of this id can have given this name to its branch. */
  isBranchOf(taskId: Id, branch: string): boolean;
  /** Whether something of another project here has this id. */
  isTaken(id: Id): boolean;
}

export interface CheckedTask {
  id: Id;
  title: string;
  branch: string | null;
  baseSha: Sha | null;
  headSha: Sha | null;
  isOpen: boolean;
}

export interface CheckedRows {
  project: Extract<HandoverRow, { row: 'project' }>;
  tasks: CheckedTask[];
  roles: Extract<HandoverRow, { row: 'role' }>[];
  /** What has to come as a file of its own. */
  pictures: ReadonlyMap<Id, number>;
  logs: ReadonlySet<Id>;
}

export interface RowCheck {
  /** One line of what came. Throws `invalid` with a reason that quotes nothing of it. */
  take(line: string): HandoverRow;
  /** After the last one. */
  end(): CheckedRows;
}

export const createRowCheck = ({ projectId, baseBranch, isBranchOf, isTaken }: RowCheckOptions): RowCheck => {
  const all = new Set<Id>();
  const of = { task: new Set<Id>(), session: new Set<Id>(), turn: new Set<Id>(), message: new Set<Id>(), question: new Set<Id>() };
  const pictures = new Map<Id, number>();
  const logs = new Set<Id>();
  const branches = new Set<string>();
  const tasks: CheckedTask[] = [];
  const roles: CheckedRows['roles'] = [];
  /** Named before they came: what a task waits for, and the turn that submitted it or wrote a list. */
  const later: { kind: 'task' | 'turn'; id: Id }[] = [];
  let project: CheckedRows['project'] | null = null;
  let at = 0;
  let notes = 0;
  let retired = 0;
  let count = 0;

  const fail = (why: string): never => {
    throw new OrcError('invalid', `Row ${count} does not fit: ${why}`);
  };
  const mustKnow = (kind: keyof typeof of, id: Id | null): void => {
    if (id !== null && !of[kind].has(id)) fail(`it names a ${kind} that did not come`);
  };
  const fresh = (id: Id): void => {
    if (!UUID.test(id)) fail('its id is none of this app');
    if (all.has(id)) fail('its id came twice');
    if (isTaken(id)) fail('something else here has its id');
    all.add(id);
  };
  const address = (who: Sender): void => mustKnow('task', taskIdOf(who));
  const event = ({ event: { type, payload, projectId: owner, sessionId } }: Extract<HandoverRow, { row: 'event' }>): void => {
    if (owner !== projectId) fail('it belongs to another project');
    if (!SHOWN.has(type)) fail('no transcript shows such an event');
    mustKnow('session', sessionId);
    if ('turnId' in payload && payload.turnId) mustKnow('turn', payload.turnId);
    if (type === 'message.created') mustKnow('message', payload.message.id);
    if (type === 'question.created') mustKnow('question', payload.question.id);
    if (type !== 'message.created' && sessionId === null) fail('it belongs to no conversation');
  };

  const look = (row: HandoverRow): void => {
    const place = ORDER.indexOf(row.row);
    if (place < at || (at === 0 && (project === null) !== (row.row === 'project'))) fail('it came out of order');
    at = place;
    switch (row.row) {
      case 'project':
        if (row.id !== projectId || !UUID.test(row.id)) fail('it is another project');
        if (row.baseBranch !== baseBranch) fail('it has another base branch');
        project = row;
        return;
      case 'role':
        if (roles.some(({ name }) => name === row.name) || roles.length >= MAX_ROLES) fail('a role came twice, or there are too many');
        if (new Set(row.bindings.map(({ rank }) => rank)).size < row.bindings.length || new Set(row.bindings.map(({ provider, auth }) => `${provider}/${auth}`)).size < row.bindings.length) {
          fail('an account came twice');
        }
        roles.push(row);
        return;
      case 'task': {
        fresh(row.id);
        of.task.add(row.id);
        const { id, title, branch, baseSha, headSha, dependsOn, submission } = row;
        if (branch !== null) {
          // On Windows and most Macs two spellings are one name.
          const spelled = branch.normalize('NFC').toLowerCase();
          if (branch === baseBranch || !isBranchOf(id, branch) || branches.has(spelled)) fail('its branch is not its own');
          branches.add(spelled);
        } else if (headSha !== null) fail('it has commits without a branch');
        if (headSha !== null && baseSha === null) fail('it has commits that build on nothing');
        if (dependsOn.includes(id)) fail('it waits for itself');
        later.push(...dependsOn.map(other => ({ kind: 'task' as const, id: other })), ...(submission ? [{ kind: 'turn' as const, id: submission.turnId }] : []));
        tasks.push({ id, title, branch, baseSha, headSha, isOpen: !isTaskOver(row.state) });
        return;
      }
      case 'session':
        fresh(row.id);
        mustKnow('task', row.taskId);
        of.session.add(row.id);
        if (row.todo) later.push({ kind: 'turn', id: row.todo.turnId });
        return;
      case 'turn':
        fresh(row.id);
        mustKnow('session', row.sessionId);
        of.turn.add(row.id);
        return;
      case 'message':
        fresh(row.id);
        mustKnow('task', row.taskId);
        mustKnow('session', row.sessionId);
        mustKnow('turn', row.source?.turnId ?? null);
        mustKnow('turn', row.deliveredTurn);
        address(row.sender);
        address(row.recipient);
        // Later, a message of another project with this key would be taken for one that was sent already.
        if ((row.idempotencyKey.match(UUIDS) ?? []).some(isTaken)) fail('its key belongs to something else here');
        of.message.add(row.id);
        return;
      case 'question':
        fresh(row.id);
        mustKnow('session', row.sessionId);
        mustKnow('turn', row.turnId);
        address(row.askedBy);
        if (row.askedBy !== LEAD_ROLE && taskIdOf(row.askedBy) === null && roleOf(row.askedBy) === null) fail('no agent asked it');
        of.question.add(row.id);
        return;
      case 'hold':
        fresh(row.id);
        mustKnow('task', row.taskId);
        mustKnow('question', row.questionId);
        address(row.createdBy);
        return;
      case 'gate_run':
        fresh(row.id);
        mustKnow('task', row.taskId);
        if (row.hasLog) logs.add(row.id);
        return;
      case 'role_chat':
        if (row.role === LEAD_ROLE || !roles.some(({ name }) => name === row.role)) fail('it names a role that did not come');
        return;
      case 'note':
        fresh(row.id);
        if ((row.retiredAt === null ? ++notes : ++retired) > MAX_NOTES) fail('there are too many notes');
        mustKnow('task', row.author?.taskId ?? null);
        return;
      case 'picture':
        fresh(row.id);
        mustKnow('message', row.messageId);
        mustKnow('task', row.taskId);
        mustKnow('session', row.seenIn);
        pictures.set(row.id, row.bytes);
        return;
      case 'event':
        return event(row);
    }
  };

  return {
    take: line => {
      count += 1;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        return fail('it is no JSON');
      }
      const row = handoverRowSchema.safeParse(value);
      if (!row.success) {
        const [issue] = row.error.issues;
        return fail(`${issue?.path.join('.') || 'it'} is not as agreed`);
      }
      look(row.data);
      return row.data;
    },
    end: () => {
      count += 1;
      for (const { kind, id } of later) mustKnow(kind, id);
      if (!roles.some(({ name }) => name === LEAD_ROLE)) fail('there is no Manager');
      if (project === null) return fail('there is no project');
      return { project, tasks, roles, pictures, logs };
    },
  };
};
