/** Two computers that share the checks of a project, and gates that write down where they run and wait when a test wants it. */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_LENDING, type Id, type Lending, type Sha } from '@orc/contracts';
import type { Core } from '../../core.ts';
import { createReview } from '../../merging/review.ts';
import { step } from '../../tasks/steps.ts';
import { eventually, pair, type Computer } from './link-bench.ts';
import { commitIn, gitIn, newProject, shareWith, startSharer, type Sharer } from './share-bench.ts';
import type { LinkOptions } from '../link.ts';

/** Fails while broken.txt exists. While `hold-<name>` exists, it goes on and shows that it is alive. */
const gateScript = (notes: string) => `const fs = require('node:fs');
const path = require('node:path');
const name = process.argv[2];
const at = file => path.join(${JSON.stringify(notes)}, file);
fs.appendFileSync(at('ran.txt'), name + ' ' + process.cwd() + '\\n');
const beat = () => {
  if (fs.existsSync(at('hold-' + name))) return fs.appendFileSync(at('beats-' + name), process.pid + '\\n'), setTimeout(beat, 30);
  console.log('checked ' + name);
  process.exitCode = fs.existsSync('broken.txt') ? 1 : 0;
};
beat();
`;
const gate = (name: string, more: object = {}) => ({ name, run: `node gate.cjs ${name}`, timeoutSec: 120, ...more });

/** `linkSlots`: for all that this helper works for. */
export const lend = async (helper: Computer, to: Id, lending: Partial<Lending> = {}, linkSlots = 2): Promise<void> => {
  helper.app.store.tx(w => w.saveSettings({ machine: { linkSlots } }));
  await helper.browser.call('setLending', { params: { id: to }, body: { lending: { ...DEFAULT_LENDING, mode: 'checks', ...lending }, severalMains: true } });
};

export const createNotes = (near: Computer) => {
  const dir = path.join(path.dirname(near.dataDir), 'notes');
  mkdirSync(dir);
  const read = (file: string): string => (existsSync(path.join(dir, file)) ? readFileSync(path.join(dir, file), 'utf8') : '');
  return {
    files: (config: object = {}) => ({
      'minion.json': JSON.stringify({ gates: [gate('typecheck'), gate('boundaries'), gate('test')], ...config }),
      'gate.cjs': gateScript(dir),
      '.gitignore': '.env\n',
    }),
    hold: (name: string) => writeFileSync(path.join(dir, `hold-${name}`), ''),
    letGo: (name: string) => rmSync(path.join(dir, `hold-${name}`), { force: true }),
    /** Which gates ran, each with the computer whose data folder they ran in. */
    ran: (...computers: Computer[]): string[] =>
      read('ran.txt').split('\n').filter(Boolean).map(line => {
        const [name, ...cwd] = line.split(' ');
        // The folder can be written in another way, such as with a short name.
        return `${name} ${computers.find(({ dataDir }) => cwd.join(' ').toLowerCase().includes(path.basename(path.dirname(dataDir)).toLowerCase()))?.name}`;
      }),
    /** Of the gate that is held: the process, once for each sign of life. */
    signs: (name: string): string[] => read(`beats-${name}`).split('\n').filter(Boolean),
    beats: (name = 'typecheck'): number => read(`beats-${name}`).length,
    clear: () => ['ran.txt', 'beats-typecheck', 'beats-boundaries'].forEach(file => rmSync(path.join(dir, file), { force: true })),
  };
};
export type Notes = ReturnType<typeof createNotes>;
/** How many of the gate that is held run now, on all computers together. */
export const beating = async (notes: Notes, name = 'typecheck'): Promise<number> => {
  const before = notes.signs(name).length;
  await new Promise(resolve => setTimeout(resolve, 400));
  return new Set(notes.signs(name).slice(before)).size;
};
export const isBeating = async (notes: Notes, name?: string): Promise<boolean> => (await beating(notes, name)) > 0;

let made = 0;
/** A commit that a worker has submitted, waiting for its checks. */
export const submit = (main: Computer, { id: projectId, root, base }: { id: Id; root: string; base: Sha }, files: Record<string, string> = {}, patch: { maker?: Id; machineId?: Id } = {}) => {
  const { store } = main.app;
  const id = `c${++made}`;
  const branch = `minion/${id}-work`;
  const folder = path.join(path.dirname(root), `work-${id}`);
  gitIn(root, ['worktree', 'add', '-q', '-b', branch, folder, 'main']);
  const headSha = commitIn(folder, { [`${id}.txt`]: id, ...files });
  gitIn(root, ['worktree', 'remove', '--force', folder]);
  const role = store.read.roles(projectId).find(({ access }) => access === 'write')!.name;
  const at = Date.now();
  store.tx(w => {
    w.createTask({ id, projectId, role, title: `Work ${id}`, brief: 'b', acceptance: 'a', createdAt: at });
    w.updateTask(id, { branch, baseSha: base, submission: { turnId: 'x', summary: 's' } }, at);
    if (patch.maker !== undefined) w.addTaskMaker(id, patch.maker, at);
    if (patch.machineId !== undefined) w.updateTask(id, { machineId: patch.machineId }, at);
    step(w, id, { t: 'dispatched' }, at);
    step(w, id, { t: 'submitted' }, at, { patch: { headSha } });
  });
  return { id, headSha, branch };
};
export const inState = (main: Computer, id: Id, ...states: string[]) =>
  eventually(`${id} in ${states.join(' or ')}, not ${JSON.stringify([main.app.store.read.task(id)?.state, main.app.store.read.task(id)?.wait, main.app.store.read.task(id)?.lastError])}`, async () => {
    const task = main.app.store.read.task(id)!;
    return states.includes(task.state) && task;
  });
export const runsOf = (main: Computer, taskId: Id) =>
  main.app.store.read.gateRuns({ taskId }).toSorted((a, b) => a.startedAt - b.startedAt).map(({ gate: name, status, phase, machineId }) => `${phase} ${name} ${status} ${machineId === undefined ? 'here' : 'there'}`);
/** As the owner does in the app. */
export const approve = ({ app: { store } }: Computer, taskId: Id): void => {
  const review = createReview({ store, newId: () => crypto.randomUUID(), clock: Date.now } as Core);
  store.tx(w => review.approve(w, taskId, w.task(taskId)!.headSha!, Date.now()));
};

/** A PC that shares a project with a Mac, which lends itself for checks. */
export const startCheckers = async ({ config = {}, options = {}, lending = {}, ignored = false }: { config?: object; options?: LinkOptions; lending?: Partial<Lending> | null; ignored?: boolean } = {}) => {
  const [pc, mac]: [Sharer, Sharer] = await Promise.all([startSharer('PC', options), startSharer('Mac', options)]);
  await pair(pc, mac);
  const notes = createNotes(pc);
  const project = await newProject(pc, notes.files(config));
  pc.app.store.tx(w => w.updateProject(project.id, { mergePolicy: 'manual' }));
  await shareWith(pc, mac, project.id, ignored);
  const [pcId, macId] = [await pc.id(), await mac.id()];
  if (lending) {
    await lend(mac, pcId, lending);
    await eventually('the offer', async () => pc.app.store.read.machine(macId)?.offer?.mode === (lending.mode ?? 'checks'));
  }
  return { pc, mac, project, notes, pcId, macId, ran: () => notes.ran(pc, mac), helperJobs: () => mac.app.store.read.openRemoteJobs({ direction: 'in' }) };
};
