/** Computers that work on the tasks of one of them, with simulated agents that are signed in to the same account everywhere. */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_LENDING, type Id, type Lending, type NewTask } from '@orc/contracts';
import type { FakeScript, FakeStep } from '@orc/provider-fake';
import { emitTask } from '../../tasks/steps.ts';
import { lend } from './check-bench.ts';
import { eventually, pair, type Computer } from './link-bench.ts';
import { newProject, share, startSharer, type Sharer } from './share-bench.ts';
import type { LinkOptions } from '../link.ts';

/** On every computer under an id of its own, as with real ones. */
export const accountOn = (computer: Computer): Id => `acc-${computer.name}`;
export const signIn = (computer: Computer, identity = 'same@example.com'): Id => {
  const id = accountOn(computer);
  const homeDir = path.join(computer.dataDir, 'accounts', id);
  // As the simulated program keeps it: the app looks again at each start.
  mkdirSync(homeDir, { recursive: true });
  writeFileSync(path.join(homeDir, 'fake-login.json'), JSON.stringify({ label: identity, plan: null, expiresAt: null }));
  computer.app.store.tx(w => {
    w.createAccount({ id, alias: `Account of ${computer.name}`, provider: 'claude', auth: 'subscription', homeDir, sandbox: 'not_applicable', createdAt: Date.now() });
    w.updateAccount(id, { status: 'ready', identity, maxParallel: 10 });
  });
  return id;
};

export const workOn = (title: string, ...steps: FakeStep[]): FakeScript => ({ name: title, match: { role: 'worker', prompt: title }, steps });
export const submitted: FakeStep = { type: 'mcp', tool: 'submit_result', input: { summary: 'Did it' }, required: true };
export const hang: FakeStep[] = [{ type: 'text', text: 'Ready' }, { type: 'hang' }];

let made = 0;
/** As the Manager makes one. By default for the role that may change files. */
export const addTask = (main: Computer, projectId: Id, title: string, input: Partial<NewTask> = {}): Id => {
  const id = `w${++made}`;
  main.app.store.tx(w => {
    w.createTask({ id, projectId, role: 'developer', title, brief: `Brief of ${title}`, acceptance: 'It is done', createdAt: Date.now(), ...input });
    emitTask(w, id, Date.now());
  });
  return id;
};
export const taskOf = (main: Computer, id: Id) => main.app.store.read.task(id)!;
/** Where a task runs now: the name of a computer, or null for none. */
export const placeOf = (main: Computer, id: Id): string | null => {
  const { state, machineId } = taskOf(main, id);
  if (state !== 'running') return null;
  return machineId === null ? main.name : (main.app.store.read.machine(machineId)?.name ?? 'nobody knows');
};
/** What the agents on a computer were started with. */
export const turnsOn = (computer: Computer) => computer.fakes.claude.turns;
export const jobsHere = (helper: Computer) => helper.app.store.read.openRemoteJobs({ direction: 'in' });

export const lendWork = async (helper: Computer, main: Computer, lending: Partial<Lending> = {}, linkSlots = 2): Promise<void> => {
  const [mainId, helperId] = [await main.id(), await helper.id()];
  const wanted = { ...DEFAULT_LENDING, mode: 'custom' as const, reports: true, roles: ['developer'], accounts: [accountOn(helper)], ...lending };
  await lend(helper, mainId, wanted, linkSlots);
  await eventually('the offer', async () => {
    const offer = main.app.store.read.machine(helperId)?.offer;
    if (wanted.mode === 'off') return offer?.mode === 'off';
    return offer?.mode === wanted.mode && offer.slots === linkSlots && offer.roles.join() === wanted.roles.join() && main.app.store.read.machineAccounts(helperId).length === wanted.accounts.length && offer.foreign === wanted.foreign && offer.full === wanted.full;
  });
};

export interface WorkersOptions {
  helpers?: string[];
  slots?: number;
  lending?: Partial<Lending>;
  linkSlots?: number;
  files?: Record<string, string>;
  options?: LinkOptions;
}
/** A PC with a project, and helpers that lend themselves for everything a worker does. `slots`: how many agents may work on the PC itself, `linkSlots`: how much each helper runs. */
export const startWorkers = async ({ helpers: names = ['Mac'], slots = 0, lending = {}, linkSlots, files = {}, options = {} }: WorkersOptions = {}) => {
  const [pc, ...helpers] = (await Promise.all(['PC', ...names].map(name => startSharer(name, options)))) as [Sharer, ...Sharer[]];
  for (const computer of [pc, ...helpers]) signIn(computer);
  for (const helper of helpers) await pair(pc, helper);
  const project = await newProject(pc, files);
  const bindings = [{ accountId: accountOn(pc), rank: 0, model: null }];
  for (const [name, access] of [['developer', 'write'], ['adviser', 'read']] as const) await pc.browser.call('saveRole', { params: { id: project.id, name }, body: { title: name, access, instructions: `Rules of ${name}`, bindings } });
  pc.app.store.tx(w => {
    w.updateProject(project.id, { mergePolicy: 'manual' });
    // Zero would mean one at the least, and a test wants to say who works.
    w.saveSettings({ general: { workerSlots: Math.max(1, slots) } });
  });
  if (slots === 0) addTask(pc, project.id, 'Blocks the PC');
  pc.scripts.push(workOn('Blocks the PC', ...hang));
  if (slots === 0) await eventually('the PC to be busy', async () => pc.app.store.read.tasks({ states: ['running'] }).length === 1);
  await share(pc, await Promise.all(helpers.map(async helper => ({ id: await helper.id() }))), project.id);
  for (const helper of helpers) {
    const pcId = await pc.id();
    await eventually('the helper to know the project', async () => helper.app.store.read.projectCopies(pcId).some(({ projectId }) => projectId === project.id));
    await lendWork(helper, pc, lending, linkSlots);
  }
  const machineIds = await Promise.all(helpers.map(helper => helper.id()));
  return { pc, helpers, mac: helpers[0]!, mini: helpers[1]!, project, pcId: await pc.id(), macId: machineIds[0]!, machineIds };
};
