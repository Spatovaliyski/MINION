import path from 'node:path';
import { AUTONOMY, DIRECT_ROLE, isTaskOver, LEAD_ROLE, newRole, OrcError, takesOver, TEAM_TEMPLATE, type Id, type Ms, type NewTeam, type ProjectPatch, type ProjectView, type Reader, type Role, type Writer } from '@orc/contracts';
import type { Git } from '@orc/git';
import type { Core } from '../core.ts';
import { emitProject, emitRoles, isDecidedHere, need, needMainProject, needProject, startsHere } from '../emit.ts';
import type { Handlers } from '../http/routes.ts';
import type { Lead } from '../lead/lead.ts';
import { requireStricter } from '../tasks/steps.ts';
import type { Tasks } from '../tasks/tasks.ts';
import { createLocate, refusal } from './locate.ts';
import { APP_FOLDER, holds, holdsApp } from './ownFolder.ts';
import { summaryOf, type ConfigReader } from './projectConfig.ts';
import { makeDirect, rolesMoved } from './roles.ts';

const MAX_NAME = 60;

export interface Projects {
  add(input: {
    rootPath: string;
    name?: string | undefined;
    baseBranch?: string | undefined;
    copyTeamFrom?: Id | undefined;
    team?: NewTeam | undefined;
    acceptRunsApp?: true | undefined;
  }): Promise<ProjectView>;
  handlers: Handlers;
}

/** The names of the roles that tasks still need, also in a project that was taken out of the app. */
export const rolesWithTasks = (read: Reader, projectId: Id): Set<string> =>
  new Set(read.tasks({ projectId }).flatMap(({ state, role }) => (isTaskOver(state) ? [] : [role])));

/** Git leaves out everything else without a word, so the owner would never learn why a file is missing. */
const isPlainPath = (file: string): boolean =>
  !/^[a-z]:/i.test(file) && file.split(/[\\/]/).every(part => part !== '' && part !== '.' && part !== '..');

export const createProjects = ({ store, clock, newId }: Core, git: Pick<Git, 'inspect' | 'copyCandidates'>, readConfig: ConfigReader, chats: Pick<Lead, 'roleChanged' | 'roleDeleted'>, tasks: Pick<Tasks, 'teamChanged' | 'chooseReviewer' | 'review'>, appFolder = APP_FOLDER): Projects => {
  const locate = createLocate(git, readConfig);

  /**
   * The roles, accounts and rules of another project, or new roles, whose accounts the owner still
   * has to choose. In a project that was here before, a role of the new team keeps the accounts it had,
   * and the roles that aren't in that team go, unless unfinished tasks need them.
   */
  const giveTeam = (w: Writer, projectId: Id, { copyTeamFrom, team = [...TEAM_TEMPLATE] }: { copyTeamFrom?: Id | undefined; team?: NewTeam | undefined }): void => {
    const needed = rolesWithTasks(w, projectId);
    const stays = (name: string, next: readonly { name: string; access: string }[]): boolean => needed.has(name) && !takesOver(next, name);
    if (copyTeamFrom === undefined) {
      const known = new Map(w.roles(projectId).map(({ name, bindings }) => [name, bindings]));
      for (const { name, ...role } of team) if (!stays(name, team)) w.saveRole(projectId, name, { ...newRole(role), bindings: known.get(name) ?? [], reportsTo: 'lead', contacts: [] });
      for (const name of known.keys()) if (name !== LEAD_ROLE && !needed.has(name) && !team.some(role => role.name === name)) w.deleteRole(projectId, name);
      return;
    }
    const copied = w.roles(copyTeamFrom);
    for (const { projectId: _, name, ...role } of copied) if (!stays(name, copied)) w.saveRole(projectId, name, role);
    w.updateProject(projectId, { rules: needProject(w, copyTeamFrom).rules });
  };

  /** `withReviews`: work in review goes by it at once. Otherwise whoever was asked keeps the question. */
  const update = (id: Id, { leadReviews, ...patch }: ProjectPatch, withReviews = false): ProjectView => {
    needMainProject(store.read, id);
    return store.tx(w => {
      const at = clock();
      if (patch.runsOn === 'helpers' && w.projectHelpers(id).length === 0) throw new OrcError('rule_broken', 'No linked computer works for this project yet. Turn one on for it first');
      const save = () => w.updateProject(id, patch);
      if (withReviews) tasks.review.around(w, id, save, at);
      else save();
      if (patch.mode === 'direct') makeDirect(w, id, at);
      if (leadReviews !== undefined) tasks.chooseReviewer(w, id, leadReviews, at);
      emitProject(w, id, at);
      return need(w.projectView(id), 'project');
    });
  };

  /**
   * The same as when single roles are saved and deleted: conversations and open work of a project that
   * was here before must not wait for a role that is gone, or for one that may not decide any more.
   */
  const passOn = (w: Writer, projectId: Id, before: readonly Role[], at: Ms): void => {
    const after = w.roles(projectId);
    for (const { name } of before) if (!after.some(role => role.name === name)) chats.roleDeleted(w, { projectId, role: name }, at);
    const moved = rolesMoved(before, after);
    for (const name of moved.length > 0 ? moved : [null]) tasks.teamChanged(w, projectId, name, at);
  };

  /** The roles as they were are `before`. To be told outside of the transaction: it reads what was stored, and ends conversations in transactions of its own. */
  const tellChats = (projectId: Id, before: readonly Role[]): void => {
    for (const { name } of store.read.roles(projectId)) chats.roleChanged({ projectId, role: name }, before.find(role => role.name === name) ?? null);
  };

  const add: Projects['add'] = async ({ rootPath, name, baseBranch, copyTeamFrom, team, acceptRunsApp }) => {
    if (copyTeamFrom !== undefined) needProject(store.read, copyTeamFrom);
    const { root, branch, config } = await locate({ rootPath, baseBranch });
    // Last, so that the owner is only asked about a folder that can be added.
    if (!acceptRunsApp && holdsApp(root, appFolder)) throw refusal('rule_broken', 'runs_app', 'The app itself runs from this folder, so every merge would change the running program');

    // Another computer is bringing its project there.
    const isReserved = store.read.handovers({ open: true }).some(({ rootPath: wanted }) => wanted !== null && holds(wanted, root) && holds(root, wanted));
    if (isReserved) throw new OrcError('conflict', 'A project of another computer is on its way into this folder');

    const at = clock();
    const { view, replaced } = store.tx(w => {
      const fresh = newId();
      const id = w.createProject({
        id: fresh,
        name: name ?? (path.basename(root) || root).slice(0, MAX_NAME),
        rootPath: root,
        baseBranch: branch,
        config: summaryOf(config),
        createdAt: at,
      });
      const before = w.roles(id);
      // A folder that was in the app before comes back with the team it had. So does a copy to read, whatever was chosen.
      const isNewTeam = id === fresh || (isDecidedHere(w, id) && (copyTeamFrom !== undefined || team !== undefined));
      if (isNewTeam) giveTeam(w, id, { copyTeamFrom, team });
      emitProject(w, id, at, 'project.created');
      emitRoles(w, id, at);
      w.emit({ type: 'rules.updated', payload: { projectId: id, rules: needProject(w, id).rules }, projectId: id, at });
      const isReplaced = isNewTeam && id !== fresh;
      if (isReplaced) passOn(w, id, before, at);
      return { view: need(w.projectView(id), 'project'), replaced: isReplaced ? before : null };
    });
    if (replaced) tellChats(view.id, replaced);
    return view;
  };

  const replaceTeam = (id: Id, team: NewTeam): void => {
    needMainProject(store.read, id);
    const before = store.tx(w => {
      const at = clock();
      const roles = w.roles(id);
      giveTeam(w, id, { team });
      emitRoles(w, id, at);
      emitProject(w, id, at);
      passOn(w, id, roles, at);
      return roles;
    });
    tellChats(id, before);
  };

  return {
    add,
    handlers: {
      listProjects: () => ({ projects: store.read.projects().map(({ id }) => need(store.read.projectView(id), 'project')) }),
      addProject: ({ body }) => add(body),
      checkFolder: async ({ body }) => {
        const { root, branch } = await locate(body);
        const known = store.read.projectByPath(root);
        if (known && known.archivedAt === null) throw new OrcError('conflict', 'This project was already added');
        return { rootPath: root, branch };
      },
      replaceTeam: ({ params: { id }, body: { team } }) => {
        replaceTeam(id, team);
        return { ok: true };
      },
      getProject: ({ params }) => {
        needProject(store.read, params.id);
        return need(store.read.projectView(params.id), 'project');
      },
      updateProject: ({ params, body }, { arrivedAt }) => {
        // Otherwise a stolen phone could let agents merge without anybody looking.
        if (arrivedAt === 'remote' && body.mergePolicy !== undefined && body.mergePolicy !== 'manual') {
          throw new OrcError('forbidden', 'Only on the computer can you let work be merged without your approval');
        }
        if (arrivedAt === 'remote' && body.freshReview === true) {
          throw new OrcError('forbidden', 'Only on the computer can you let a change of lockfiles or test settings be merged without your approval');
        }
        if (arrivedAt === 'remote' && body.pushPolicy === 'auto') {
          throw new OrcError('forbidden', 'Only on the computer can you let work go online by itself');
        }
        // The Manager only reads. This one changes the owner's own folder, so the PC decides that there is one.
        if (arrivedAt === 'remote' && body.mode === 'direct' && !store.read.role(params.id, DIRECT_ROLE)) {
          throw new OrcError('forbidden', 'Only on the computer can you let an agent work without the team for the first time');
        }
        requireStricter(store.read, params.id, body.leadReviews, arrivedAt);
        return update(params.id, body);
      },
      setApprovalMode: ({ params, body }) => update(params.id, { approvalMode: body.mode }),
      setAutonomy: ({ params, body: { level } }, { arrivedAt }) => {
        if (arrivedAt === 'remote' && level !== 'ask') throw new OrcError('forbidden', 'Only on the computer can you let work go on without you');
        return update(params.id, AUTONOMY[level], true);
      },
      setCopyFiles: ({ params, body: { files } }) => {
        const wrong = files.find(file => !isPlainPath(file));
        if (wrong !== undefined) throw new OrcError('invalid', `This is not a path inside the project: ${wrong}`);
        return update(params.id, { copyFiles: [...new Set(files.map(file => file.replaceAll('\\', '/')))] });
      },
      copyFileCandidates: async ({ params: { id } }) => ({ files: await git.copyCandidates(needProject(store.read, id).rootPath) }),
      saveRules: ({ params: { id }, body: { rules } }) => {
        needMainProject(store.read, id);
        store.tx(w => {
          w.updateProject(id, { rules });
          w.emit({ type: 'rules.updated', payload: { projectId: id, rules }, projectId: id, at: clock() });
        });
        return { rules };
      },
      removeProject: ({ params: { id } }) => {
        // A copy to read can go too. That changes nothing on the computer that decides about it.
        if (needProject(store.read, id).mainState !== 'elsewhere') needMainProject(store.read, id);
        else if (store.read.handovers({ projectId: id, open: true }).length > 0) {
          const isGiven = store.read.handovers({ projectId: id, open: true }).some(({ direction }) => direction === 'out');
          throw new OrcError('conflict', isGiven ? 'The other computer has not taken this project yet. Until then this may be the only copy' : 'This project is on its way back to this computer. Stop that first');
        }
        const at = clock();
        store.tx(w => {
          // A task is at work too while its folder is prepared or its result is stored.
          const tasks = w.tasks({ projectId: id, states: ['running', 'verifying'] });
          if (tasks.length > 0 || w.runningTurns({ projectId: id }).length > 0) throw new OrcError('busy', 'An agent is still working in this project. Stop it first');
          w.archiveProject(id, at);
          w.emit({ type: 'project.removed', payload: { projectId: id }, projectId: id, at });
        });
        return { ok: true };
      },
      projectUsage: ({ params: { id } }) => {
        needProject(store.read, id);
        return store.read.projectUsage(id);
      },
      projectConfig: async ({ params: { id } }) => {
        const project = needProject(store.read, id);
        const config = await readConfig(project);
        const summary = summaryOf(config);
        const isNew = JSON.stringify(summary) !== JSON.stringify(needProject(store.read, id).config);
        // Everybody may look. What is kept of it belongs to whoever decides about the project.
        if (isNew && startsHere(store.read, id)) update(id, { config: summary });
        return config;
      },
      snapshot: ({ params: { id } }) => {
        needProject(store.read, id);
        return need(store.read.snapshot(id, clock()), 'project');
      },
    },
  };
};
