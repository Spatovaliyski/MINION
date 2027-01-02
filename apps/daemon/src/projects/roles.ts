import { AUTO_EFFORT, AUTO_MODEL, DIRECT_ROLE, isOwnersRole, LEAD_ROLE, OrcError, REVIEWER_ROLE, type Id, type Ms, type Role, type RoleInput, type Writer } from '@orc/contracts';
import type { Core } from '../core.ts';
import { emitProject, emitRoles, need, needMainProject, needProject } from '../emit.ts';
import type { Handlers } from '../http/routes.ts';
import type { Lead } from '../lead/lead.ts';
import { post } from '../tasks/post.ts';
import type { Tasks } from '../tasks/tasks.ts';

/** Names of the roles that report to somebody else now. */
export const rolesMoved = (before: readonly Role[], after: readonly Role[]): string[] =>
  after.filter(role => isOwnersRole(before.find(({ name }) => name === role.name)) !== isOwnersRole(role)).map(({ name }) => name);

/** What the owner can't choose for the agent that works without the team. */
const DIRECT_FIXED = { title: 'Agent', access: 'write', reportsTo: 'owner', contacts: [], active: true } satisfies Partial<RoleInput>;

/** Without accounts of its own it gets those of the Manager, because the owner chose them for talking to. */
export const makeDirect = (w: Writer, projectId: Id, at: Ms): void => {
  const before = w.role(projectId, DIRECT_ROLE);
  if (before && before.bindings.length > 0) return;
  // Auto chooses by the difficulty of a task, and there is none.
  const bindings = (w.role(projectId, LEAD_ROLE)?.bindings ?? []).map(({ model, effort, ...binding }) => ({
    ...binding,
    model: model === AUTO_MODEL ? null : model,
    ...(effort !== undefined && effort !== AUTO_EFFORT && { effort }),
  }));
  w.saveRole(projectId, DIRECT_ROLE, { ...DIRECT_FIXED, instructions: before?.instructions ?? '', bindings });
  emitRoles(w, projectId, at);
};

/** Which account does the work of a project, and with which instructions. */
export const createRoles = ({ store, clock, newId }: Core, chats: Pick<Lead, 'roleChanged' | 'roleDeleted'>, tasks: Pick<Tasks, 'teamChanged'>): Handlers => {
  const change = (projectId: Id, name: string, write: (w: Writer) => void): void => {
    needMainProject(store.read, projectId);
    store.tx(w => {
      const at = clock();
      const before = isOwnersRole(w.role(projectId, name));
      write(w);
      emitRoles(w, projectId, at);
      tasks.teamChanged(w, projectId, isOwnersRole(w.role(projectId, name)) === before ? null : name, at);
    });
  };
  /**
   * A conversation of the Manager that goes on got the team at its beginning. It hears of a change with its next
   * turn, which this alone doesn't cause. Switched back before that turn, there is nothing to say.
   */
  const tellManager = (w: Writer, { projectId, name, title, active }: Role, at: Ms): void => {
    if (!w.openLeadSession(projectId)?.providerRef) return;
    const about = `switch:${name}:`;
    const unread = w.pendingMessages(projectId, 'lead').find(({ idempotencyKey }) => idempotencyKey.startsWith(about));
    if (unread) return w.withdrawMessage(unread.idempotencyKey);
    const body = active
      ? `The owner has switched on the role "${title}" (${name}). It works on its tasks and can get new ones.`
      : `The owner has switched off the role "${title}" (${name}). It can't get new tasks or be asked, and its open tasks wait until it is on again.`;
    post(w, newId, { key: `${about}${newId()}`, projectId, taskId: null, sender: 'system', recipient: 'lead', body, wakes: false }, at);
  };
  return {
    listRoles: ({ params: { id } }) => {
      needProject(store.read, id);
      return { roles: store.read.roles(id) };
    },
    saveRole: ({ params: { id, name }, body }) => {
      if (name === REVIEWER_ROLE) throw new OrcError('conflict', 'This name belongs to MINION. Choose another one');
      const before: Role | null = store.read.role(id, name);
      if (name === DIRECT_ROLE) need(before, 'role');
      change(id, name, w => {
        // From a page that was opened before a role was deleted. A later role with that name must not be asked for that reason.
        const others = w.roles(id).filter(other => other.name !== name);
        const contacts = body.contacts?.filter(contact => others.some(other => other.name === contact));
        w.saveRole(id, name, { ...body, contacts, ...(name === DIRECT_ROLE && DIRECT_FIXED) });
        const after = need(w.role(id, name), 'role');
        if (before !== null && before.active !== after.active) tellManager(w, after, clock());
        // Its conversation shows it by its title in the project's view.
        if (before !== null && before.title !== body.title) emitProject(w, id, clock());
      });
      chats.roleChanged({ projectId: id, role: name }, before);
      return need(store.read.role(id, name), 'role');
    },
    deleteRole: ({ params: { id, name } }) => {
      if (name === DIRECT_ROLE) throw new OrcError('conflict', 'The agent that works without the team can not be deleted');
      if (name === REVIEWER_ROLE) throw new OrcError('conflict', 'This role belongs to MINION and can not be deleted');
      change(id, name, w => {
        const at = clock();
        w.deleteRole(id, name);
        chats.roleDeleted(w, { projectId: id, role: name }, at);
        // A pause or wait of its conversation is part of the project's view, and went with it.
        emitProject(w, id, at);
      });
      return { ok: true };
    },
  };
};
