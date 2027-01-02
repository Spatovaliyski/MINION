import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { TLSSocket } from 'node:tls';
import {
  canBeLent,
  HELPER_GRACE_MS,
  LINK_ANSWER_MS,
  LINK_LOAD_MS,
  linkMessage,
  machineNameOf,
  OrcError,
  type EventType,
  type Id,
  type Lending,
  type LinkMessage,
  type LinkMessageName,
  type LinkState,
  type LinkStatus,
  type MachineLimits,
  type MachineView,
  type RemoteJobRecord,
  type TeamService,
  type Writer,
} from '@orc/contracts';
import type { Gates } from '@orc/gates';
import type { Git } from '@orc/git';
import type { Core } from '../core.ts';
import { emitProject, need } from '../emit.ts';
import { homeName } from '../home/networks.ts';
import type { Handlers } from '../http/routes.ts';
import { describeError } from '../log.ts';
import { isOlder } from '../machine/setup.ts';
import type { Elsewhere, TurnProviders } from '../places.ts';
import { chosenFor } from '../tasks/place.ts';
import { emitTask } from '../tasks/steps.ts';
import { createChecksHere } from './checksHere.ts';
import { createChecksThere, type ChecksThere } from './checksThere.ts';
import { openChannel, sayGoodbye, type Peer } from './channel.ts';
import { createCopies, QUARANTINE } from './copies.ts';
import { createDoor } from './door.ts';
import { createFinder, type FinderParts } from './finding.ts';
import { createHandover, type HandoverParts } from './handover.ts';
import { createHelping, type Helping } from './helping.ts';
import { createIdentities, machineIdOf } from './identity.ts';
import { createJobs, type Jobs } from './jobs.ts';
import { needLinkGit } from './gitVersion.ts';
import { lendsToOthers, machineViews, offerTo } from './lending.ts';
import { createLentWorks } from './lentWorks.ts';
import { createLoads, type LoadsParts } from './loads.ts';
import { createMains } from './mains.ts';
import { createTurns, TRANSFER_TIMING, type TransferTiming } from './packs.ts';
import { createPairing } from './pairing.ts';
import { createReach, type ReachParts } from './reach.ts';
import { createReleases } from './releases.ts';
import { refusalOf } from './rights.ts';
import { STAGING } from './staging.ts';
import { createSessions, LINK_TIMING, type LinkTiming, type Receiver } from './sessions.ts';
import { createSharing, type Sharing } from './sharing.ts';
import { createSpace } from './space.ts';
import { createTasksHere } from './tasksHere.ts';
import { createTasksThere, type TasksThere, type TasksThereParts } from './tasksThere.ts';

/** How often this computer looks whether its own addresses have changed. */
const LOOK_EVERY_MS = 60_000;
/** For somebody without a known key to say what they want. */
const FIRST_WORD_MS = 10_000;
/** How often this computer looks for copies of projects that are too old. */
const SWEEP_EVERY_MS = 3_600_000;
/** Between two offers to one computer. Each job that begins or ends makes a new one, and it accepts only so many in a minute. */
const OFFER_EVERY_MS = 3000;
/** From all other computers together. */
const MAX_RECEIVING = 2;
type EventArea = EventType extends `${infer Area}.${string}` ? Area : never;
/** What can end a job, or change what others hear. */
const MATTERS: ReadonlySet<string> = new Set(['project', 'roles', 'task', 'machine', 'settings', 'handover'] satisfies EventArea[]);
/** What can change what is lent. */
const LENDING_MATTERS: ReadonlySet<string> = new Set(['account', 'quota', 'settings'] satisfies EventArea[]);

const MACHINES: ReadonlySet<string> = new Set(['machine'] satisfies EventArea[]);

/** What tests change, so that nothing touches a real network. */
export interface LinkOptions {
  port?: number;
  bind?: string;
  addresses?: ReachParts['addresses'];
  tailnet?: ReachParts['tailnet'];
  hasTailnetRange?: ReachParts['hasTailnetRange'];
  /** Of this computer: what it calls itself, and its name in the network. */
  name?: string;
  networkName?: string | null;
  version?: string;
  timing?: Partial<LinkTiming>;
  loadMs?: number;
  transfer?: { timing?: Partial<TransferTiming>; keepFree?: number; freeDisk?(): number; graceMs?: number };
  /** The home folder of the owner. */
  home?: string;
  find?: Pick<FinderParts, 'port' | 'bind' | 'newSocket'>;
  /** Gives a test what no route reaches. */
  onCreated?(link: Link): void;
}

export interface LinkParts {
  core: Core;
  git: Git;
  gates: Gates;
  /** Runs the agents that work here for others. */
  providers: TurnProviders;
  mcpUrl(): string;
  /** The team of this computer, for its own agents on others. */
  callTool: TasksThereParts['callTool'];
  toolsOf: TasksThereParts['toolsOf'];
  /** Who may start can be another now. */
  kick(): void;
  /** What a handover needs of the projects of this computer. */
  readConfig: HandoverParts['readConfig'];
  busy: HandoverParts['busy'];
  handoffs: HandoverParts['handoffs'];
  review: HandoverParts['review'];
  /** Ends the agents that run for a project. */
  interrupt(projectId: Id): void;
  appFolder?: string;
  /** What this computer has room for now. */
  limits(): MachineLimits;
  /** How busy this computer is. Null when it can't be measured. */
  load: LoadsParts['measure'];
  /** How many jobs of others run here. */
  onWork(count: number): void;
  /** Whether a computer is connected that may send work at any time. */
  onLending(isLending: boolean): void;
  /** A linked computer says that it has a newer version. */
  onNewer?(version: string): void;
  /** The same each time, because other computers keep it. 0 takes any free one. */
  port: number;
  /** Where other computers listen that use the usual port. */
  defaultPort: number;
  version: string;
  /** What Tailscale says the addresses of this computer are. */
  tailnet(): Promise<string[]>;
  options?: LinkOptions;
}

export interface Link {
  handlers: Handlers;
  /** The one service that handles this kind of message. Who sent it, and whether they may, has been checked before. */
  receive<N extends LinkMessageName>(name: N, receiver: Receiver<N>): void;
  /** Throws `unavailable` with a readable reason when that computer isn't there. */
  send(machineId: Id, message: LinkMessage, bytes?: Uint8Array): void;
  /** What is said about one job, for whoever gives work to a helper or does it. */
  jobs: Jobs;
  /** As a main: sends commits and folders to a helper, and brings its work back. */
  sharing: Sharing;
  /** As a helper. */
  helping: Helping;
  /** As a main: has helpers run gates. */
  checks: ChecksThere;
  /** As a main: has agents on helpers work on tasks. */
  tasks: Elsewhere & Pick<TasksThere, 'offers' | 'away'>;
  /** As a helper: the team of the agents that work here for others. Their main answers them. */
  lentTeam: TeamService;
  start(): Promise<void>;
  stop(): Promise<void>;
}

/** Beside the ports for phones and for the home network. */
export const linkPortFor = (mainPort: number): number => {
  if (mainPort === 0) return 0;
  return mainPort + 30 <= 65535 ? mainPort + 30 : mainPort - 30;
};

/**
 * Links this MINION with those on other computers of the owner. A linked computer is no device: it reaches no route, and all it can say is
 * the closed list `linkMessages`. Off until the owner turns it on, and then only somebody with a known key gets further than the handshake.
 */
export const createLink = ({ core, git, gates, providers, mcpUrl, callTool, toolsOf, kick, readConfig, busy, handoffs, review, interrupt, appFolder, limits: machineLimits, load, onWork, onLending, onNewer, port: usualPort, defaultPort, version: realVersion, tailnet, options = {} }: LinkParts): Link => {
  const { store, clock, log, dataDir, platform } = core;
  const { port = usualPort, bind = '0.0.0.0', version = realVersion } = options;
  /** The name is asked for once, at the start: it is part of what both sides prove to each other while they pair. */
  const about = { name: machineNameOf(options.name ?? ''), version, system: platform.system };
  /** Of this run of the program. Never sent: each linked computer hears only what was made from it for that one. */
  const secret = randomBytes(32);
  const folder = path.join(dataDir, 'link');

  const identities = createIdentities(core);
  const reach = createReach({
    log,
    tailnet: options.tailnet ?? tailnet,
    ...(options.addresses && { addresses: options.addresses }),
    ...(options.hasTailnetRange && { hasTailnetRange: options.hasTailnetRange }),
  });
  const finder = createFinder({ log, clock, addresses: reach.home, ...options.find });

  let networkName: string | null = null;
  let failure: string | null = null;
  let timer: NodeJS.Timeout | null = null;
  let told = '';
  /** What each one was told last about what is lent to it. */
  const offers = new Map<Id, string>();
  const offerTimers = new Map<Id, NodeJS.Timeout>();

  const isWanted = (): boolean => store.read.settings().machine.link;
  const addresses = (): string[] => {
    const own = reach.own();
    return [...(networkName === null || own.length === 0 ? [] : [networkName]), ...own].map(address => `${address}:${door.port()}`);
  };
  const hello = (pin: string) =>
    linkMessage('hello', { ...about, addresses: addresses().slice(0, 20), instance: createHmac('sha256', secret).update(pin).digest('hex').slice(0, 32) });

  // What the page sees -----------------------------------------------------

  const status = (): LinkStatus => {
    if (!isWanted()) return { state: 'off', note: null };
    if (failure !== null) return { state: 'failed', note: failure };
    if (!door.isOpen()) return { state: 'opening', note: null };
    return { state: reach.own().length === 0 ? 'no_network' : 'on', note: null };
  };
  const views = (read: Parameters<typeof machineViews>[0]): MachineView[] => machineViews(read, sessions.state);
  const viewOf = (read: Parameters<typeof machineViews>[0], id: Id): MachineView => need(views(read).find(machine => machine.id === id), 'computer');
  const emitMachine = (w: Writer, id: Id, type: 'machine.updated' | 'machine.paired' = 'machine.updated'): void => {
    w.emit({ type, payload: { machine: viewOf(w, id) }, projectId: null, at: clock() });
  };
  const announce = (): void => {
    const link = status();
    if (JSON.stringify(link) === told) return;
    told = JSON.stringify(link);
    store.tx(w => w.emit({ type: 'link.updated', payload: { link }, projectId: null, at: clock() }));
  };
  const state = async (isLocal: boolean): Promise<LinkState> => {
    const machines = views(store.read).map(machine => {
      const busy = machine.state === 'connected' ? loads.of(machine.id) : null;
      return busy ? { ...machine, load: busy } : machine;
    });
    const identity = isLocal ? identities.known() : null;
    return {
      link: status(),
      machines,
      local: isLocal
        ? {
            // Any free one is only known once it is open.
            port: door.port() || defaultPort,
            addresses: addresses(),
            fingerprint: identity?.pin ?? '',
            machines: store.read.machines().map(({ id, pin, addresses: known }) => ({ id, fingerprint: pin, addresses: known })),
            copies: await copies.list(),
          }
        : null,
    };
  };

  // Lending ----------------------------------------------------------------

  const forgetOffer = (id: Id): void => {
    offers.delete(id);
    clearTimeout(offerTimers.get(id));
    offerTimers.delete(id);
  };
  const offer = (id: Id): void => {
    // The one that waits says how it is then.
    if (offerTimers.has(id)) return;
    const machine = store.read.machine(id);
    if (!machine || machine.revokedAt !== null || sessions.state(id) !== 'connected') return;
    const body = offerTo(store.read, machine);
    const text = JSON.stringify(body);
    if (offers.get(id) === text) return;
    offers.set(id, text);
    sessions.send(id, linkMessage('offer', body));
    offerTimers.set(
      id,
      setTimeout(() => {
        offerTimers.delete(id);
        offer(id);
      }, OFFER_EVERY_MS),
    );
  };
  /** What is lent to one can change what the others hear. */
  const offerAll = (): void => {
    for (const { id, revokedAt } of store.read.machines()) if (revokedAt === null) offer(id);
  };

  /** A job with this computer has begun or ended, on either side. */
  const jobsChanged = (id: Id): void => {
    if (store.read.machine(id)?.revokedAt === null) store.tx(w => emitMachine(w, id));
    offerAll();
    onWork(store.read.openRemoteJobs({ direction: 'in' }).length);
  };

  /** Work can come at any time then, so this computer must not fall asleep. */
  const tellLending = (): void => onLending(store.read.machines().some(({ id, revokedAt, lending }) => revokedAt === null && lending.mode !== 'off' && sessions.state(id) === 'connected'));

  // Coming and going --------------------------------------------------------

  /** Deletes what is here of the projects of computers that are no longer linked. What is still in use goes at the next start. */
  const sweep = async (): Promise<void> => {
    if (!existsSync(folder)) return;
    for (const entry of readdirSync(folder)) {
      if (store.read.machine(entry)?.revokedAt == null) continue;
      try {
        await copies.settle(entry);
        // Paired again while the last work on it ended.
        if (store.read.machine(entry)?.revokedAt == null) continue;
        // A project that waits here for its owner can be the last copy.
        const gone = handover.keeps(entry) ? readdirSync(path.join(folder, entry)).filter(name => !name.startsWith(STAGING)).map(name => path.join(entry, name)) : [entry];
        for (const name of gone) await platform.removeDir(path.join(folder, name), folder);
        copies.forgetAll(entry);
      } catch (error) {
        log('warn', 'A folder of an unlinked computer could not be deleted yet', describeError(error));
      }
    }
  };

  const revoke = (w: Writer, id: Id, why: 'unlinked' | 'key_copied'): boolean => {
    const at = clock();
    const shared = w.sharedProjects(id);
    const waiting = shared.flatMap(projectId => chosenFor(w, projectId, machineId => machineId === id));
    if (!w.revokeMachine(id, why, at)) return false;
    if (why === 'unlinked') w.emit({ type: 'machine.unlinked', payload: { machineId: id }, projectId: null, at });
    else emitMachine(w, id);
    for (const projectId of shared) if (w.project(projectId)?.archivedAt === null) emitProject(w, projectId, at);
    for (const taskId of waiting) emitTask(w, taskId, at);
    return true;
  };
  /** From here on nothing of it counts, and then its connections go. */
  const unlink = async (id: Id, why: 'unlinked' | 'key_copied'): Promise<void> => {
    if (store.tx(w => revoke(w, id, why))) await ended(id, why);
  };
  const ended = async (id: Id, why: 'unlinked' | 'key_copied'): Promise<void> => {
    log('info', `The link to another computer ended: ${why}`, { machineId: id });
    forgetOffer(id);
    jobs.look();
    lentWorks.forget({ machineId: id });
    // First, so that the other one still hears that a handover came to nothing. And before the folder of that computer goes: what was made for a
    // project that did not arrive is listed there.
    const gone = handover.unlinked(id);
    const cut = sessions.cut(id, linkMessage('unlink', {}));
    offerAll();
    await cut;
    await gone;
    await sweep();
  };
  const inBackground = (work: Promise<void>): void => void work.catch(error => log('error', 'Ending a link was not clean', describeError(error)));

  const sessions = createSessions({
    core,
    dial: (...target) => door.dial(...target),
    ownId: () => identities.known()?.id ?? null,
    version,
    hello,
    timing: { ...LINK_TIMING, ...options.timing },
    onChange: id => {
      if (sessions.state(id) !== 'connected') {
        forgetOffer(id);
        cutJobs(id);
        handover.cut(id);
      }
      store.tx(w => emitMachine(w, id));
      const there = store.read.machine(id)?.version;
      if (there !== undefined && sessions.state(id) === 'version_mismatch' && isOlder(version, there)) onNewer?.(there);
    },
    onReady: id => {
      // What was said on the connection before is lost.
      cutJobs(id);
      forgetOffer(id);
      // First of all: whoever is no longer the main of a project has to learn it before it does anything for it.
      mains.greet(id);
      handover.ready(id);
      offer(id);
      loads.greet(id);
      sharing.greet(id);
      checksHere.ready(id);
      checks.ready(id);
      tasks.ready(id);
      // It can take work again.
      kick();
    },
    onUnlink: id => inBackground(unlink(id, 'unlinked')),
    onCopied: id => inBackground(unlink(id, 'key_copied')),
    onCommit: (channel, commit) => pairing.onCommit(channel, commit),
    isPairing: () => pairing.isWaiting(),
  });

  const loads = createLoads({
    measure: load,
    connected: () => store.read.machines().flatMap(({ id, revokedAt }) => (revokedAt === null && sessions.state(id) === 'connected' ? [id] : [])),
    send: (id, body) => sessions.send(id, linkMessage('load', body)),
    log,
    everyMs: options.loadMs ?? LINK_LOAD_MS,
  });
  const jobs = createJobs(core, sessions);
  const lentWorks = createLentWorks(core);
  const cutJobs = (id: Id): void => {
    jobs.cut(id);
    checksHere.cut(id);
    checks.cut(id);
    tasks.cut(id);
  };
  const { keepFree, freeDisk, graceMs = HELPER_GRACE_MS } = options.transfer ?? {};
  const limits = { timing: { ...TRANSFER_TIMING, ...options.transfer?.timing }, receiving: createTurns(MAX_RECEIVING), ...(keepFree !== undefined && { keepFree }) };
  // One for each computer, but no limit in all: one that never confirms anything would keep the others waiting.
  const sending = createTurns(Infinity);
  const space = createSpace({ core, folder, ...(keepFree !== undefined && { keepFree }), ...(freeDisk && { freeDisk }) });
  const copies = createCopies({ core, git, jobs, space, folder, isConnected: id => sessions.state(id) === 'connected', onForget: (machineId, projectId) => lentWorks.forget({ machineId, projectId }), isGivenUp: (read, by, projectId, epoch) => mains.isGivenUp(read, by, projectId, epoch) });
  const helping = createHelping({ core, git, gates, sessions, jobs, copies, space, folder, limits, sending, idle: of => tasksHere.idle(of), onForget: lentWorks.forget });
  const tasksHere = createTasksHere({ core, providers, sessions, jobs, copies, folderOf: helping.folderOf, shown: lentWorks, mcpUrl, onChange: jobsChanged });
  const sharing = createSharing({ core, git, gates, sessions, jobs, folder, limits, sending, graceMs });
  const checksHere = createChecksHere({ core, git, gates, sessions, jobs, copies, helping, agents: tasksHere, shown: lentWorks, limits: machineLimits, graceMs, onChange: jobsChanged });
  const timing = { ...LINK_TIMING, ...options.timing };
  const asMain = {
    core,
    sessions,
    jobs,
    sharing,
    answerMs: LINK_ANSWER_MS,
    // The helper can notice later than this computer that the connection is gone, and only then begins to wait.
    graceMs: graceMs + timing.silenceMs + 2 * timing.pingMs,
    onChange: jobsChanged,
  };
  const tasks = createTasksThere({ ...asMain, callTool, toolsOf, kick });
  const checks = createChecksThere({ ...asMain, onResume: tasks.resumed });
  const releases = createReleases(core, identities);
  const handover = createHandover({
    core,
    git,
    readConfig,
    sessions,
    jobs,
    releases,
    busy,
    handoffs,
    review,
    kick,
    folder,
    graceMs,
    answerMs: limits.timing.workMs,
    ...(keepFree !== undefined && { keepFree }),
    ...(appFolder !== undefined && { appFolder }),
    ...(options.home !== undefined && { home: options.home }),
  });
  const mains = createMains({ core, identities, releases, sessions, jobs, copies, handoffs, review, interrupt, drop: handover.drop, recovered: handover.recovered, settle: handover.settle, kick, inBackground });
  let sweeper: NodeJS.Timeout | null = null;
  let unsubscribe = (): void => {};
  /** What a crash has left, before anybody is connected. */
  const tidy = async (): Promise<void> => {
    const steps = [
      handover.start,
      sweep,
      async () => {
        for (const { id } of store.read.machines()) await git.clearTransfers(path.join(folder, id, QUARANTINE));
      },
      async () => checksHere.start(),
      helping.start,
      sharing.start,
      copies.sweep,
    ];
    // Each of them, also when one before could not finish: some delete files with secrets.
    for (const step of steps) await step().catch(error => log('warn', 'Not everything of other computers could be cleaned up', describeError(error)));
  };

  const pairing = createPairing({
    core,
    identity: identities.own,
    about,
    dial: (...target) => door.dial(...target),
    addresses,
    hello,
    isCopied: pin => {
      const machine = store.read.machine(machineIdOf(pin));
      return machine?.pin === pin && machine.revokedWhy === 'key_copied';
    },
    onChange: () => {
      if (!pairing.isWaiting()) finder.hide();
      // Nothing in it: events are stored, and go to every device.
      store.tx(w => w.emit({ type: 'link.pairing', payload: {}, projectId: null, at: clock() }));
    },
    complete: (channel, greeting, hasGreeted) => {
      const { pin, publicKey, dialled } = channel.peer;
      const id = machineIdOf(pin);
      const { name: theirName, system, version: theirs, addresses: known } = greeting;
      store.tx(w => {
        // It was linked before and doesn't know that any more. Nothing of the old link stays.
        if (w.machine(id)?.revokedAt === null) revoke(w, id, 'unlinked');
        w.pairMachine({ id, name: theirName, pin, publicKey, addresses: [...new Set([...(dialled === null ? [] : [dialled]), ...known])].slice(0, 20), system, version: theirs, pairedAt: clock() });
        emitMachine(w, id, 'machine.paired');
      });
      forgetOffer(id);
      lentWorks.forget({ machineId: id });
      void sessions.cut(id, linkMessage('error', { code: 'busy' }));
      log('info', 'Linked with another computer', { machineId: id });
      door.welcome(channel.socket, pin);
      sessions.take(id, channel, { hello: greeting, hasGreeted });
    },
  });

  const onConnection = (socket: TLSSocket, peer: Peer): void => {
    const machine = store.read.machineByPin(peer.pin);
    if (machine) return sessions.take(machine.id, openChannel(socket, peer, log));
    // Linked once, and nobody could tell it that this is over. It gets that one word, and nothing of it is read.
    const isFormer = store.read.machine(machineIdOf(peer.pin))?.pin === peer.pin;
    const bye = linkMessage('unlink', {});
    if (!pairing.isWaiting()) return isFormer ? void sayGoodbye(socket, bye) : void socket.destroy();
    const channel = openChannel(socket, peer, log);
    const late = setTimeout(() => void channel.close(), FIRST_WORD_MS);
    channel.listen({
      sides: isFormer ? ['pair_types', 'main'] : ['pair_types'],
      isSameVersion: false,
      isStrict: true,
      onMessage: message => {
        clearTimeout(late);
        if (message.t === 'pair.commit') pairing.onCommit(channel, message);
        else void channel.close(isFormer ? bye : undefined);
      },
      onClose: () => clearTimeout(late),
    });
  };
  const door = createDoor({
    log,
    port,
    bind,
    defaultPort,
    reach,
    identity: identities.own,
    linked: () => store.read.machines().filter(({ revokedAt }) => revokedAt === null),
    onConnection,
  });

  sessions.receive('offer', (from, { accounts, t: _, v: __, ...said }) => {
    store.tx(w => {
      w.updateMachine(from, { offer: said });
      w.saveMachineAccounts(from, [...new Map(accounts.map(account => [account.accountKey, account])).values()]);
      // Before whoever hears of it asks who has room.
      checks.offered(from);
      tasks.offered(from);
      emitMachine(w, from);
    });
  });

  sessions.receive('load', (from, { t: _, v: __, ...said }) => loads.heard(from, said));

  // On and off --------------------------------------------------------------

  const open = async (): Promise<void> => {
    if (door.isOpen()) return;
    failure = null;
    try {
      identities.own();
      await reach.refresh();
      await door.open();
      log('info', `Linked computers can reach this one on port ${door.port()}`);
      sessions.start();
      loads.start();
      timer = setInterval(() => void reach.refresh().then(announce), LOOK_EVERY_MS);
    } catch (error) {
      const { code, syscall } = error as NodeJS.ErrnoException;
      // Windows also keeps ranges of ports to itself, and calls that a missing permission.
      failure =
        syscall === 'listen' && (code === 'EADDRINUSE' || code === 'EACCES')
          ? `Port ${port} on this computer is not free. Close the program that uses it, then try again`
          : error instanceof OrcError
            ? error.message
            : 'The port for linked computers could not be opened. The log has the details';
      log('warn', 'The port for linked computers could not be opened', describeError(error));
    }
  };
  const close = async (): Promise<void> => {
    if (timer) clearInterval(timer);
    timer = null;
    pairing.stop();
    finder.stop();
    for (const id of [...offerTimers.keys()]) forgetOffer(id);
    offers.clear();
    loads.stop();
    await sessions.stop();
    tellLending();
    await door.close();
  };
  const save = (link: boolean): void =>
    store.tx(w => {
      w.saveSettings({ machine: { link } });
      w.emit({ type: 'settings.updated', payload: { settings: w.settings() }, projectId: null, at: clock() });
    });

  /** One change after the other, or turning it off could overtake turning it on. */
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(action: () => Promise<T>): Promise<T> => {
    const next = last.then(action, action);
    last = next.catch(() => {});
    return next;
  };
  const needOn = (): void => {
    if (!isWanted() || !door.isOpen()) throw new OrcError('rule_broken', 'Turn on the link to other computers first');
  };

  /** Whether this computer would still accept a job that it has. One whose terms nobody knows is not covered. */
  const isCovered = (lending: Lending, { kind, role, isFull, isForeign, accountId }: RemoteJobRecord): boolean => {
    const work = kind === 'check' ? { kind } : role === null ? null : { kind, role };
    if (work === null || refusalOf(lending, { work, full: isFull, foreign: isForeign }) !== null) return false;
    return kind === 'check' || (accountId !== null && lending.accounts.includes(accountId));
  };

  const handlers: Handlers = {
    ...sharing.handlers,
    ...handover.handlers,
    ...mains.handlers,
    ...lentWorks.handlers,
    deleteProjectCopy: async ({ params: { id, projectId } }) => {
      await copies.discard(id, projectId);
      return { ok: true };
    },
    linkState: (_, visitor) => state(visitor.arrivedAt === 'local' && visitor.device?.kind === 'local'),
    turnOnLink: () =>
      inTurn(async () => {
        if (!isWanted()) save(true);
        checksHere.takeAgain();
        await open();
        announce();
        return state(true);
      }),
    turnOffLink: () =>
      inTurn(async () => {
        save(false);
        failure = null;
        // While the others can still hear that they have to do it themselves.
        checks.endAll();
        tasks.endAll();
        await checksHere.endAll();
        await close();
        store.tx(w => {
          for (const { machineId, id } of w.openRemoteJobs({ direction: 'in' })) w.endRemoteJob(machineId, id, 'cancelled', clock());
        });
        jobs.look();
        announce();
        return state(true);
      }),
    renewLinkIdentity: () =>
      inTurn(async () => {
        pairing.stop();
        for (const { id } of store.read.machines()) handover.needFree(id);
        // Whoever has a copy of the old key must not be able to pass the new one off as theirs, so every link starts again.
        await Promise.all(store.read.machines().flatMap(({ id, revokedAt }) => (revokedAt === null ? [unlink(id, 'unlinked')] : [])));
        await close();
        identities.renew();
        if (isWanted()) await open();
        announce();
        return state(true);
      }),

    linkPairing: () => ({ pairing: pairing.view() }),
    createLinkPairing: async () => {
      needOn();
      await reach.refresh();
      const view = pairing.create();
      finder.show({ name: about.name, port: door.port() });
      return view;
    },
    joinLink: async ({ body: { address, code } }) => {
      needOn();
      await reach.refresh();
      return pairing.join(address, code);
    },
    confirmLinkPairing: ({ body }) => pairing.confirm(body.number),
    rejectLinkPairing: () => {
      pairing.reject();
      return { ok: true };
    },
    cancelLinkPairing: () => {
      pairing.cancel();
      return { ok: true };
    },
    findMachines: () => {
      needOn();
      return finder.look();
    },
    foundMachines: () => finder.found(),

    unlinkMachine: async ({ params: { id }, body }) => {
      need(store.read.machine(id), 'computer');
      const copyMayGo = body?.copyMayGo === true;
      handover.needFree(id, { copyMayGo });
      if (copyMayGo) await handover.discard(id);
      await unlink(id, 'unlinked');
      // It may have been unlinked before, by the other one.
      if (copyMayGo) await sweep();
      return { ok: true };
    },
    takeHandover: async ({ params: { id }, body: { name } }) => {
      // Otherwise nobody could be connected, and the word of the other one could be on its way.
      needOn();
      const { machineId, projectId } = handover.takeOver(id, name, (w, from) => void revoke(w, from, 'unlinked'));
      kick();
      // The project is here already, whatever becomes of the rest.
      await ended(machineId, 'unlinked').catch(error => log('error', 'Ending a link was not clean', describeError(error)));
      return need(store.read.projectView(projectId), 'project');
    },
    setLending: async ({ params: { id }, body: { lending, severalMains } }) => {
      if (lending.mode !== 'off') await needLinkGit(core);
      const view = store.tx(w => {
        const machine = need(w.machine(id), 'computer');
        if (machine.revokedAt !== null) throw new OrcError('rule_broken', `"${machine.name}" is no longer linked`);
        if (lending.mode !== 'off' && machine.lending.mode === 'off' && severalMains !== true && lendsToOthers(w, id)) {
          throw new OrcError('rule_broken', 'This computer already works for another one. Their programs could read and change the projects of each other here. Confirm that first');
        }
        for (const accountId of lending.accounts) {
          const account = w.account(accountId);
          if (!account || account.removedAt !== null) throw new OrcError('not_found', 'This account does not exist');
          if (!canBeLent(account)) throw new OrcError('rule_broken', "Codex accounts can't be lent yet, because Codex agents could read all files of this user");
        }
        w.updateMachine(id, { lending });
        // As if each were offered now. Its programs end with it.
        for (const job of w.openRemoteJobs({ machineId: id, direction: 'in' })) {
          if (!isCovered(lending, job)) w.endRemoteJob(id, job.id, 'cancelled', clock());
        }
        emitMachine(w, id);
        return viewOf(w, id);
      });
      jobs.look();
      offerAll();
      return view;
    },
  };

  const link: Link = {
    handlers,
    receive: sessions.receive,
    send: sessions.send,
    jobs,
    sharing,
    helping,
    checks,
    tasks,
    lentTeam: tasksHere.team,
    start: () =>
      inTurn(async () => {
        handover.recover();
        if (options.name === undefined) about.name = machineNameOf(await platform.computerName());
        networkName = options.networkName === undefined ? homeName(await platform.localName()) : options.networkName;
        await tidy();
        checks.start();
        tasks.start();
        sweeper = setInterval(() => void copies.sweep().catch(error => log('warn', 'Old copies of projects could not be deleted', describeError(error))), SWEEP_EVERY_MS);
        sweeper.unref();
        unsubscribe = store.subscribe(events => {
          const isAbout = (areas: ReadonlySet<string>): boolean => events.some(({ type }) => areas.has(type.split('.')[0]!));
          if (isAbout(LENDING_MATTERS)) offerAll();
          if (isAbout(MACHINES)) tellLending();
          if (!isAbout(MATTERS)) return;
          jobs.look();
          mains.tell();
          sharing.tell();
          tasks.look();
        });
        if (isWanted()) await open();
        told = JSON.stringify(status());
      }),
    stop: () =>
      inTurn(async () => {
        unsubscribe();
        if (sweeper) clearInterval(sweeper);
        checks.stop();
        tasks.stop();
        await checksHere.endAll();
        jobs.stop();
        copies.stop();
        space.stop();
        await close();
        await handover.stop();
        await checksHere.settled();
        await tasksHere.settled();
        await helping.settled();
        lentWorks.stop();
      }),
  };
  options.onCreated?.(link);
  return link;
};
