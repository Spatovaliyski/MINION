import { linkMessage, OrcError, type HandoverRelease, type Id, type LinkBody, type ProjectRecord, type Reader, type TaskRecord, type Writer, type MachineRecord, type Ms } from '@orc/contracts';
import type { Core } from '../core.ts';
import { emitProject, need, needProject } from '../emit.ts';
import type { Handlers } from '../http/routes.ts';
import type { Copies } from './copies.ts';
import type { Identities } from './identity.ts';
import type { Jobs } from './jobs.ts';
import { bodyOf, MAX_STEPS, type ProvenRelease, type Releases } from './releases.ts';
import type { Sessions } from './sessions.ts';
import { stepDown, type HandoffsOf } from './stepDown.ts';

/** As many as a message holds. */
const MAX_CLAIMS = 200;
/** Of a main that comes back without having handed anything over. */
const NOTHING_HANDED_OVER = '0'.repeat(64);

export interface MainsParts {
  core: Core;
  identities: Pick<Identities, 'known'>;
  releases: Releases;
  sessions: Pick<Sessions, 'receive' | 'send' | 'state'>;
  jobs: Pick<Jobs, 'look'>;
  copies: Pick<Copies, 'forget'>;
  handoffs: HandoffsOf;
  /** Asks for the review of a task again. */
  review(w: Writer, task: TaskRecord, at: Ms): void;
  /** Ends the agents that still run for a project. */
  interrupt(projectId: Id): void;
  /** A handover of this project can't go on. Inside of a transaction. */
  drop(w: Writer, projectId: Id, at: Ms): void;
  /** The owner took back a project that was given away. Inside of a transaction. */
  recovered(w: Writer, projectId: Id, at: Ms): void;
  /** What `drop` and `recovered` leave to do. */
  settle(): void;
  kick(): void;
  inBackground(work: Promise<void>): void;
}

/**
 * Who is the main of a project that was handed over once. Computers that connect show each other their proofs, before anything of the
 * project can start: one that was away for long, or whose data was restored from a backup, learns of the new main only so.
 */
export interface Mains {
  handlers: Pick<Handlers, 'recoverMain' | 'chooseMain'>;
  /** First of all, when it has just connected. */
  greet(machineId: Id): void;
  /** After a change: whoever has not heard it yet. */
  tell(): void;
  /** So that the projects that came here are not worked on for their old main as well. */
  isGivenUp(read: Reader, by: Id, projectId: Id, epoch: number): boolean;
}

export const createMains = ({ core, identities, releases, sessions, jobs, copies, handoffs, review, interrupt, drop, recovered, settle, kick, inBackground }: MainsParts): Mains => {
  const { store, clock, newId, log } = core;
  const told = new Map<Id, string>();

  // What this computer says ----------------------------------------------------------

  /**
   * Whether all of the project has gone from one of the two to the other. The new main can then have taken it over on its owner's word alone,
   * when the old one seemed to be gone for good. Nobody signed that, so it is enough to stop both, and for nothing else.
   */
  const wentOver = (read: Reader, projectId: Id, machineId: Id): boolean => read.handovers({ projectId, machineId }).some(({ digest }) => digest !== null);

  /** Whoever helps with it, or was its main once, also when the owner has taken it back from them since. */
  const concerns = (read: Reader, { id, mainState, mainMachineId }: ProjectRecord, { id: machineId, pin, publicKey }: MachineRecord): boolean =>
    (mainState === 'conflict' && mainMachineId === machineId) ||
    read.projectHelpers(id).some(helper => helper.machineId === machineId) ||
    read.handovers({ projectId: id, machineId, open: true }).length > 0 ||
    wentOver(read, id, machineId) ||
    read.releases(id).some(release => release.newPin === pin || releases.signerOf(release) === pin || (release.oldKey === null && releases.isBy(release, publicKey)));

  const claimsFor = (read: Reader, machine: MachineRecord): LinkBody<'mains'> => {
    const mains = read.projects().flatMap(project => {
      const { id: projectId, mainState, mainMachineId, mainEpoch } = project;
      if (mainState === 'elsewhere') {
        // Given to it by the owner's choice. With a handover it hears this on its own way.
        const last = read.releases(projectId).findLast(({ epoch }) => epoch === mainEpoch);
        const isGiven = mainMachineId === machine.id && last?.newPin === machine.pin && releases.isOwn(read, projectId, releases.signerOf(last) ?? '') && read.handover(last.handoverId) === null;
        return isGiven ? [{ projectId, epoch: mainEpoch, releases: [bodyOf(last)] }] : [];
      }
      const chain = releases.own(read, projectId);
      const last = chain.at(-1);
      return last && concerns(read, project, machine) ? [{ projectId, epoch: last.epoch, releases: chain.map(bodyOf) }] : [];
    });
    return { mains: mains.slice(0, MAX_CLAIMS) };
  };
  const tellOne = (machineId: Id): void => {
    const machine = store.read.machine(machineId);
    if (!machine || sessions.state(machineId) !== 'connected') return;
    const body = claimsFor(store.read, machine);
    const text = JSON.stringify(body);
    if (text === (told.get(machineId) ?? JSON.stringify({ mains: [] }))) return;
    told.set(machineId, text);
    sessions.send(machineId, linkMessage('mains', body));
  };

  // What others say ------------------------------------------------------------------

  /**
   * Whether a release names a handover of this computer without being the step that belongs to it: then it would make a key of somebody else look
   * like one of this computer, see `isOwn`. The real step is stored with the handover. Without it, after an old backup, its signature shows it.
   */
  const isBorrowed = (read: Reader, { handoverId }: HandoverRelease, proven?: ProvenRelease): boolean => {
    if (read.handover(handoverId) === null) return false;
    const pin = identities.known()?.pin;
    return !proven || (releases.signerOf(proven) !== pin && proven.newPin !== pin);
  };
  const save = (w: Writer, proven: readonly ProvenRelease[]): void => {
    for (const release of proven) if (!isBorrowed(w, release, release)) w.saveRelease(release);
  };

  /** What it says about a project that this computer decides about, or thinks it does. */
  const againstOwn = (from: MachineRecord, project: ProjectRecord, proven: readonly ProvenRelease[]): void => {
    const { id: projectId, mainState, mainEpoch, mainMachineId } = project;
    const { read } = store;
    const { epoch } = proven.at(-1)!;
    const isOwn = (pin: string | null): boolean => pin !== null && releases.isOwn(read, projectId, pin);
    const resign = (): void => {
      store.tx(w => {
        drop(w, projectId, clock());
        save(w, proven);
        stepDown(w, projectId, { machineId: from.id, epoch }, handoffs, clock());
      });
      log('warn', 'Another computer is the main one of a project, so this one stepped down', { projectId, machineId: from.id, epoch });
      settle();
      jobs.look();
      interrupt(projectId);
    };
    // This computer signed it away itself. It was away since, or its data is an old one.
    if (proven.some(release => isOwn(releases.signerOf(release)) && !isOwn(release.newPin) && release.epoch > mainEpoch)) return resign();
    const mine = releases.own(read, projectId);
    // The other way round: it hears that from this computer.
    if (mine.some(release => releases.signerOf(release) === from.pin && release.newPin !== from.pin && release.epoch > epoch)) return;
    const known = new Set(mine.flatMap(release => [releases.signerOf(release), release.newPin]));
    if (!wentOver(read, projectId, from.id) && !proven.some(release => isOwn(releases.signerOf(release)) || known.has(releases.signerOf(release)))) return refuse(from.id, projectId);
    if (mainState === 'conflict') {
      // Its owner has chosen it since.
      if (epoch > mainEpoch && mainMachineId === from.id) resign();
      return;
    }
    // With nothing signed to show for it, the other one would never hear that there are two, and go on.
    const ownClaim = mine.length === 0 ? releases.signOwn({ handoverId: newId(), projectId, epoch: mainEpoch + 1, digest: NOTHING_HANDED_OVER }) : null;
    store.tx(w => {
      const at = clock();
      drop(w, projectId, at);
      save(w, proven);
      if (ownClaim) w.saveRelease(ownClaim);
      w.setProjectMain(projectId, { state: 'conflict', machineId: from.id, epoch: Math.max(epoch, needProject(w, projectId).mainEpoch) });
      emitProject(w, projectId, at);
    });
    log('warn', 'Two computers claim the same project, so it rests until the owner chooses', { projectId, machineId: from.id });
    settle();
    interrupt(projectId);
  };

  const refuse = (machineId: Id, projectId: Id): void => log('warn', 'A linked computer claims a project without a proof that counts here', { machineId, projectId });

  /** Of another main whose work this computer does, or did. */
  const againstCopies = (from: MachineRecord, projectId: Id, proven: readonly ProvenRelease[]): void => {
    for (const copy of store.read.projectCopies()) {
      if (copy.projectId !== projectId || copy.machineId === from.id) continue;
      const pin = store.read.machine(copy.machineId)?.pin;
      if (!proven.some(release => releases.signerOf(release) === pin && release.newPin !== pin && release.epoch > copy.mainEpoch)) continue;
      store.tx(w => save(w, proven));
      inBackground(copies.forget(copy.machineId, projectId));
    }
  };

  const hear = (from: MachineRecord, { projectId, epoch, releases: shown }: LinkBody<'mains'>['mains'][number]): void => {
    const { read } = store;
    const project = read.project(projectId);
    const last = shown.at(-1);
    if (!last || last.epoch !== epoch || epoch > (project?.mainEpoch ?? 0) + MAX_STEPS || shown.some(release => release.projectId !== projectId)) return refuse(from.id, projectId);

    if (project?.mainState === 'conflict' && project.mainMachineId === from.id && epoch > project.mainEpoch) {
      const given = releases.toHere(from.id, last);
      if (given) return becomeMain(projectId, given);
    }
    const proven = releases.check(projectId, shown, from.pin);
    const arriving = read.handovers({ projectId, machineId: from.id, open: true }).find(({ direction }) => direction === 'in');
    if (arriving && epoch < arriving.epoch) {
      // The way the project took before. This computer may know none of those who signed, but others do.
      const checked = new Set(proven.map(({ handoverId }) => handoverId));
      store.tx(w => {
        save(w, proven);
        for (const release of shown) if (release.epoch <= epoch && !checked.has(release.handoverId) && !isBorrowed(w, release)) w.saveRelease({ ...bodyOf(release), oldKey: null, newPin: release === last ? from.pin : null, createdAt: clock() });
      });
      return;
    }
    if (proven.length === 0) return refuse(from.id, projectId);
    againstCopies(from, projectId, proven);
    if (!project) return;
    if (project.mainState !== 'elsewhere') return againstOwn(from, project, proven);
    if (epoch <= project.mainEpoch) return;
    const pins = new Set([...read.releases(projectId).flatMap(release => [releases.signerOf(release), release.newPin]), project.mainMachineId === null ? null : (read.machine(project.mainMachineId)?.pin ?? null)]);
    if (!proven.some(release => pins.has(releases.signerOf(release)))) return refuse(from.id, projectId);
    store.tx(w => {
      save(w, proven);
      w.setProjectMain(projectId, { state: 'elsewhere', machineId: from.id, epoch });
      emitProject(w, projectId, clock());
    });
  };
  sessions.receive('mains', (machineId, { mains }) => {
    const from = need(store.read.machine(machineId), 'computer');
    for (const claim of mains) hear(from, claim);
  });

  // What the owner decides --------------------------------------------------------------

  const nextEpoch = (read: Reader, { id, mainEpoch }: ProjectRecord): number => Math.max(mainEpoch, ...read.releases(id).map(({ epoch }) => epoch)) + 1;
  const ownPin = (): string => {
    const pin = identities.known()?.pin;
    if (pin === undefined) throw new OrcError('unavailable', 'The key of this computer is missing. Turn on the link to other computers first');
    return pin;
  };
  const backHere = (w: Writer, projectId: Id, epoch: number, at: Ms): void => {
    w.setProjectMain(projectId, { state: 'here', machineId: null, epoch });
    for (const task of w.tasks({ projectId, states: ['review'] })) review(w, task, at);
    emitProject(w, projectId, at);
  };
  const becomeMain = (projectId: Id, release: ProvenRelease): void => {
    store.tx(w => {
      w.saveRelease(release);
      backHere(w, projectId, release.epoch, clock());
    });
    kick();
  };
  /** Signed like any other change of the main, so that everybody can be shown it. */
  const claim = (projectId: Id, more: (w: Writer, at: Ms) => void = () => {}): void => {
    const release = releases.sign({ handoverId: newId(), projectId, epoch: nextEpoch(store.read, needProject(store.read, projectId)), digest: NOTHING_HANDED_OVER }, ownPin());
    store.tx(w => {
      more(w, clock());
      w.saveRelease(release);
      backHere(w, projectId, release.epoch, clock());
    });
    settle();
    kick();
  };
  const view = (projectId: Id) => need(store.read.projectView(projectId), 'project');

  return {
    handlers: {
      recoverMain: ({ params: { id }, body: { name } }) => {
        const project = needProject(store.read, id);
        if (project.mainState !== 'elsewhere') throw new OrcError('conflict', 'This computer has not given this project away');
        const machine = need(store.read.machine(project.mainMachineId!), 'computer');
        // It could still be running there, and would then merge and push as well.
        if (machine.revokedAt === null) throw new OrcError('conflict', `"${machine.name}" is the main computer of this project. Unlink it first, and only if it never runs again`);
        if (name.trim() !== project.name.trim()) throw new OrcError('invalid', 'This is not the name of the project');
        claim(id, (w, at) => recovered(w, id, at));
        log('info', 'The owner made this computer the main one of a project again', { projectId: id });
        return view(id);
      },
      chooseMain: ({ params: { id }, body: { main } }) => {
        const project = needProject(store.read, id);
        if (project.mainState !== 'conflict') throw new OrcError('conflict', 'Nobody else claims this project any more');
        if (main === 'here') {
          claim(id);
          return view(id);
        }
        const machine = need(store.read.machine(project.mainMachineId!), 'computer');
        const release = releases.sign({ handoverId: newId(), projectId: id, epoch: nextEpoch(store.read, project), digest: NOTHING_HANDED_OVER }, machine.pin);
        store.tx(w => {
          w.saveRelease(release);
          stepDown(w, id, { machineId: machine.id, epoch: release.epoch }, handoffs, clock());
        });
        jobs.look();
        interrupt(id);
        return view(id);
      },
    },
    greet: machineId => {
      told.delete(machineId);
      tellOne(machineId);
    },
    tell: () => {
      for (const { id, revokedAt } of store.read.machines()) if (revokedAt === null) tellOne(id);
    },
    isGivenUp: (read, by, projectId, epoch) => {
      const pin = read.machine(by)?.pin;
      return read.releases(projectId).some(release => releases.signerOf(release) === pin && release.newPin !== pin && release.epoch > epoch);
    },
  };
};
