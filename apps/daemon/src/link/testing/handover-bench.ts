/** A project that moves from one computer to another, with everything that a project can have. */
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { LEAD_ROLE, type HandoverState, type HandoverView, type Id, type MainState } from '@orc/contracts';

import { eventually, pair, type Computer } from './link-bench.ts';
import { newProject, startSharer, type Sharer } from './share-bench.ts';
import { signIn, submitted, workOn } from './task-bench.ts';

export const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** What both show of it. */
export const handoverOn = async (computer: Computer, projectId: Id): Promise<HandoverView | undefined> => (await computer.browser.call('listHandovers')).handovers.find(handover => handover.projectId === projectId);
export const handoverIs = async (computer: Computer, projectId: Id, state: HandoverState): Promise<HandoverView> => {
  const found = await eventually(`the handover to be "${state}" on ${computer.name}`, async () => {
    const handover = await handoverOn(computer, projectId);
    return (handover?.state === state || handover?.state === 'cancelled') && handover;
  });
  // Nothing leads out of it, so there is no use in waiting any longer.
  if (found.state !== state) throw new Error([`The handover ended on ${computer.name}: ${found.problem}`, ...computer.log.slice(-5)].join('\n'));
  return found;
};
export const mainOn = (computer: Computer, projectId: Id): MainState | null => computer.app.store.read.project(projectId)?.mainState ?? null;
/** Those that would start, merge or push something. */
export const MAINS: readonly (MainState | null)[] = ['here', 'moving', 'arrived'];
export const isMain = (computer: Computer, projectId: Id): boolean => MAINS.includes(mainOn(computer, projectId));

/** Beside the data of a computer, where nothing is yet. */
export const placeOn = (computer: Computer, name = 'moved'): string => path.join(path.dirname(computer.dataDir), name);

const call = (computer: Computer) => computer.browser.call;
export const createTask = async (computer: Computer, projectId: Id, title: string, more: object = {}): Promise<Id> => {
  const { id } = await call(computer)('createTask', { params: { id: projectId }, body: { title, brief: `Brief of ${title}`, acceptance: 'It is done', role: 'developer', ...more } });
  return id;
};
export const write = (name: string, text: string) => ({ type: 'write', path: name, content: text }) as const;

/** A computer with a project that has been worked on: chats, a merged task, one in review, a question, a note, a picture, rules and logs. */
export const fill = async (pc: Sharer) => {
  const account = signIn(pc);
  const project = await newProject(pc, { 'check.cjs': "console.log('all fine')", 'minion.json': JSON.stringify({ gates: [{ name: 'check', run: 'node check.cjs' }] }) });
  const params = { id: project.id };
  const bindings = [{ accountId: account, rank: 0, model: null }];
  const { roles } = await call(pc)('listRoles', { params });
  const lead = roles.find(({ name }) => name === LEAD_ROLE)!;
  await call(pc)('saveRole', { params: { ...params, name: LEAD_ROLE }, body: { title: lead.title, access: lead.access, instructions: lead.instructions, bindings } });
  await call(pc)('saveRole', { params: { ...params, name: 'developer' }, body: { title: 'Developer', access: 'write', instructions: 'Rules of developer', bindings } });
  await call(pc)('updateProject', { params, body: { mergePolicy: 'manual', leadReviews: false, agentTodos: false, pushPolicy: 'ask' } as never });
  await call(pc)('saveRules', { params, body: { rules: 'Be kind' } });
  await call(pc)('createNote', { body: { projectId: project.id, text: 'The sky is blue' } });
  pc.scripts.push(
    { name: 'chat', match: { role: 'lead' }, steps: [{ type: 'text', text: 'Hello owner' }, { type: 'done', text: 'Hello owner' }] },
    workOn('Landed', write('landed.txt', 'one'), submitted),
    workOn('Waits', write('waits.txt', 'two'), submitted),
  );
  await call(pc)('sendMessage', { params, body: { idempotencyKey: crypto.randomUUID(), to: 'lead', body: 'Hi team', mode: 'queue', pictures: [PICTURE] } as never });
  await eventually('the answer of the Manager', async () => pc.app.store.read.events(0, 1000).some(({ type, payload }) => type === 'message.created' && payload.message.sender === 'lead'));

  const inReview = (id: Id) => eventually(`${id} to be in review`, async () => pc.app.store.read.task(id)?.state === 'review' && pc.app.store.read.pendingApprovals({ taskId: id }).length > 0);
  const landed = await createTask(pc, project.id, 'Landed');
  await inReview(landed);
  await call(pc)('taskAction', { params: { id: landed }, body: { action: 'approve_merge', headSha: pc.app.store.read.task(landed)!.headSha! } });
  await eventually('the merge', async () => pc.app.store.read.task(landed)?.state === 'merged');
  const waits = await createTask(pc, project.id, 'Waits');
  await inReview(waits);
  const later = await createTask(pc, project.id, 'Later', { dependsOn: [waits] });
  return { project, landed, waits, later };
};
export type Filled = Awaited<ReturnType<typeof fill>>;

/** Asks for the move and accepts it. */
export const begin = async (from: Computer, to: Computer, projectId: Id, rootPath = placeOn(to)): Promise<HandoverView> => {
  await call(from)('proposeHandover', { params: { id: projectId }, body: { machineId: await to.id() } });
  const { id } = await handoverIs(to, projectId, 'proposed');
  return call(to)('acceptHandover', { params: { id }, body: { rootPath } });
};
export const move = async (from: Computer, to: Computer, projectId: Id, rootPath = placeOn(to)): Promise<HandoverView> => {
  await begin(from, to, projectId, rootPath);
  await handoverIs(from, projectId, 'done');
  return handoverIs(to, projectId, 'done');
};
export const confirm = async (to: Computer, projectId: Id) => call(to)('confirmHandover', { params: { id: (await handoverOn(to, projectId))!.id } });

export const startPair = async (): Promise<{ pc: Sharer; mac: Sharer }> => {
  const [pc, mac] = await Promise.all([startSharer('PC'), startSharer('Mac')]);
  signIn(mac);
  await pair(pc, mac);
  return { pc, mac };
};

/** Folders of transfers that are left for a computer. */
export const stagingOn = ({ dataDir }: Computer): string[] => {
  const link = path.join(dataDir, 'link');
  if (!existsSync(link)) return [];
  return readdirSync(link).flatMap(id => readdirSync(path.join(link, id)).filter(name => name.startsWith('handover-')));
};

/** Git deletes files of its own all the time, and one that is gone by now belongs to no state of the disk. */
const copyAll = (from: string, to: string): void => {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const [source, target] = [path.join(from, entry.name), path.join(to, entry.name)];
    try {
      if (entry.isDirectory()) copyAll(source, target);
      else if (!source.endsWith('-shm')) copyFileSync(source, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
};
/**
 * Keeps all that is on the disk of a computer, as it is at the moment in which each step of a handover was stored and nothing that follows has
 * happened. Put back, it is what a crash in that moment leaves, or an old backup.
 */
export const photograph = (computer: Computer) => {
  const home = path.dirname(computer.dataDir);
  const shots = `${home}-shots`;
  const taken = new Set<string>();
  const take = (name: string): void => {
    if (taken.has(name)) return;
    copyAll(home, path.join(shots, name));
    taken.add(name);
  };
  const off = computer.app.store.subscribe(events => {
    for (const { type, payload } of events) if (type === 'handover.updated') take(payload.handover.state);
  });
  return {
    taken,
    take,
    off,
    /** The computer has to be stopped. */
    putBack: (name: string): void => {
      if (!taken.has(name)) throw new Error(`There was no step "${name}" on ${computer.name}`);
      for (const entry of readdirSync(home)) rmSync(path.join(home, entry), { recursive: true, force: true, maxRetries: 10 });
      cpSync(path.join(shots, name), home, { recursive: true });
    },
    remove: (): void => rmSync(shots, { recursive: true, force: true, maxRetries: 10 }),
  };
};

