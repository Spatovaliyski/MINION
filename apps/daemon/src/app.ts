import { existsSync, mkdirSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createGates } from '@orc/gates';
import { createCommittedFiles, createGit, type Git } from '@orc/git';
import { APP_NAME, APP_SLUG, LINK_ENABLED, LOCAL_HOST_NAME, shownMachineNames, type Clock, type Log, type Ms, type Platform, type ProviderAdapter, type ProviderDeps, type ProviderId, type Store, type WorkingNow } from '@orc/contracts';
import { openStore } from '@orc/db';
import { mcpRoute, runTool } from '@orc/mcp';
import { createPlatform } from '@orc/platform';
import { createDevices } from './access/devices.ts';
import { createAccounts } from './accounts/accounts.ts';
import { createBrain } from './brain/brain.ts';
import { createExplorer } from './brain/explorer.ts';
import { dataFolder, DEFAULT_PORT, DEV_WEB_PORT, type Config } from './config.ts';
import type { Core } from './core.ts';
import { createDemo } from './demo.ts';
import { createEventHub, type HubOptions } from './http/events.ts';
import { mergeHandlers } from './http/routes.ts';
import { createServer, type ServerParts } from './http/server.ts';
import { createHome, homePortFor, type HomeOptions } from './home/home.ts';
import { watchGoals } from './lead/goals.ts';
import { createLead } from './lead/lead.ts';
import { watchQuota } from './lead/quotaWarnings.ts';
import { createLink, linkPortFor, type Link, type LinkOptions } from './link/link.ts';
import { takeLock } from './lock.ts';
import { createLog, describeError } from './log.ts';
import { scratchFolder } from './machine/agentTemp.ts';
import { createAwake } from './machine/awake.ts';
import { withDemoPrograms } from './machine/demoPrograms.ts';
import { createInstalls } from './machine/installs.ts';
import { measureLoad } from './machine/load.ts';
import { createMachine } from './machine/machine.ts';
import { createResources } from './machine/resources.ts';
import { needProgram } from './machine/setup.ts';
import { createStorage, type StorageOptions } from './machine/storage.ts';
import { startUpkeep } from './machine/upkeep.ts';
import { createOpening } from './opening/opening.ts';
import { findFfmpeg, watchWithFfmpeg } from './pictures/ffmpeg.ts';
import { createPictures } from './pictures/pictures.ts';
import { createVideos, type VideosOptions } from './pictures/videos.ts';
import { placesOf, type TurnProviders } from './places.ts';
import type { Looking } from './looking.ts';
import { createNotes } from './memory/notes.ts';
import { createMerging } from './merging/merging.ts';
import { createBrowsing } from './projects/browsing.ts';
import { createCloning } from './projects/cloning.ts';
import { createFirstCommit } from './projects/firstCommit.ts';
import { createConfigReader } from './projects/projectConfig.ts';
import { createLocate } from './projects/locate.ts';
import { createProjects } from './projects/projects.ts';
import { readRepoRules } from './projects/repoRules.ts';
import { createRoles } from './projects/roles.ts';
import { createPhone, remotePortFor, type PhoneOptions } from './phone/phone.ts';
import { createTailscale } from './phone/tailscale.ts';
import { createPushing } from './pushing/pushing.ts';
import { createProposals } from './proposal/propose.ts';
import { recover } from './recovery.ts';
import { createBranchFacts } from './tasks/facts.ts';
import { createTasks } from './tasks/tasks.ts';
import { createWork } from './tasks/work.ts';
import { createTeam, teamOfAll } from './team/team.ts';
import { createTerminals } from './terminal/terminals.ts';
import { createApprovals } from './turns/approvals.ts';
import { createCommandChecks } from './turns/danger.ts';
import { createDispatcher } from './turns/dispatcher.ts';
import { createOutputs } from './turns/outputs.ts';
import { createRunner } from './turns/runner.ts';
import { createTextStream } from './turns/texts.ts';
import { VERSION } from './version.ts';
import type { Watching } from './watching.ts';

/** What tests put in place of the real thing. */
export interface Overrides {
  platform?: Platform;
  providers?: (core: Core) => Record<ProviderId, ProviderAdapter>;
  clock?: Clock;
  log?: Log;
  hub?: HubOptions;
  phone?: PhoneOptions;
  home?: HomeOptions;
  link?: LinkOptions;
  storage?: StorageOptions;
  /** After this long without a sign of life a turn is ended. */
  silenceMs?: Ms;
  /** In place of the setting, for one command of a worker. */
  commandMs?: Ms;
  /** Left out: no agent can look at a page. */
  looking?: Looking;
  /** Left out: only ffmpeg can read videos, where there is one. */
  watching?: Watching;
  videos?: VideosOptions;
  /** Where the app runs from. */
  appFolder?: string;
  /** A linked computer has a newer version. Said each time it connects. */
  onNewer?(version: string): void;
  /** After this long the suggestion of a team goes on without the agent. */
  proposalMs?: Ms;
  /** After this long the look at a folder that isn't a project yet is given up. */
  scanMs?: Ms;
  /** How often accounts are looked through for a check that is due. */
  lookEveryMs?: Ms;
}

export interface App {
  port: number;
  /** The address to open on this PC, with a new one-time code. An earlier unused one stops working. */
  newLink(): string;
  /** The agents and checks that run right now, and for whom. */
  working(): WorkingNow;
  /** Ends the running turns, then everything else. Safe to call twice. */
  stop(): Promise<void>;
  store: Store;
}

/** For a team tool that an agent on another computer calls. Here the agent's own route has the same limit. */
const TOOL_TIMEOUT_MS = 45_000;

const realProviders = async ({ platform, dataDir, log, ...core }: Core): Promise<Record<ProviderId, ProviderAdapter>> => {
  // Loaded only when needed: the demo has to work without them.
  const [{ createClaudeProvider }, { createCodexProvider }] = await Promise.all([import('@orc/provider-claude'), import('@orc/provider-codex')]);
  const scratchDir = scratchFolder(dataDir);
  mkdirSync(scratchDir, { recursive: true });
  const checks = createCommandChecks({ platform, dataDir });
  const deps = (name: ProviderId): ProviderDeps => ({
    platform,
    program: () => needProgram({ platform, dataDir, log, ...core }, name),
    scratchDir,
    ...checks,
    log,
  });
  return {
    claude: createClaudeProvider({ commandSandbox: platform.claudeSandbox })(deps('claude')),
    codex: createCodexProvider(deps('codex')),
  };
};

/**
 * The only place where the parts of the daemon meet. A later stage creates its service here,
 * adds its handlers to the list, and gives the dispatcher its lane.
 */
export const startApp = async (config: Config, overrides: Overrides = {}): Promise<App> => {
  const realPlatform = overrides.platform ?? createPlatform(config.dataDir ? { dataDir: config.dataDir } : {});
  const platform = config.demo ? withDemoPrograms(realPlatform) : realPlatform;
  await platform.privateDir(platform.dataDir());
  const dataDir = dataFolder(platform.dataDir(), config.demo);
  mkdirSync(dataDir, { recursive: true });

  /** What has to be undone, last first, also when starting fails half way. */
  const undo: (() => unknown)[] = [];
  const log = overrides.log ?? createLog(dataDir);
  let stopping: Promise<void> | null = null;
  const stop = (): Promise<void> =>
    (stopping ??= (async () => {
      for (const step of undo.reverse()) {
        try {
          await step();
        } catch (error) {
          log('error', 'Stopping was not clean', describeError(error));
        }
      }
    })());

  try {
    const lock = takeLock(dataDir);
    undo.push(lock.release);
    const store = openStore(path.join(dataDir, `${APP_SLUG}.db`), {
      onSubscriberError: error => log('error', 'Handling an event failed', describeError(error)),
    });
    undo.push(store.close);

    // Before anything looks for a program.
    await platform.followShell({ log, isNow: config.askShell ?? false });
    const core: Core = { store, platform, clock: overrides.clock ?? Date.now, newId: () => crypto.randomUUID(), log, dataDir };
    // Before anything is started, or a crash would leave programs that nobody remembers.
    undo.push(
      platform.onProcess(change =>
        store.tx(w => (change.change === 'started' ? w.saveProcess(change) : w.deleteProcess(change.ref))),
      ),
    );
    const demo = config.demo ? createDemo(core) : null;
    const providers = overrides.providers?.(core) ?? demo?.providers ?? (await realProviders(core));
    undo.push(() => Promise.all(Object.values(providers).map(provider => provider.dispose())));

    const accounts = createAccounts(core, providers, { ...(overrides.lookEveryMs !== undefined && { lookEveryMs: overrides.lookEveryMs }) });
    undo.push(accounts.stop);
    const gitPath = () => store.read.settings().machine.programs.git;
    const plainGit = createGit({ platform, gitPath });
    const git: Git = {
      ...plainGit,
      // For whoever removes one: Windows keeps a folder that a shell stands in. One with work in it stays, and so do its terminals.
      removeWorktree: async (repo, dir) => {
        const mayGo = terminals.hasIn(dir) && (await plainGit.status(dir).then(({ dirty }) => dirty.length === 0, () => true));
        if (mayGo) await terminals.endIn(dir);
        return plainGit.removeWorktree(repo, dir);
      },
    };
    const terminals = createTerminals(core, plainGit);
    const committed = createCommittedFiles({ platform, gitPath });
    const brain = createBrain(core, git, committed);
    undo.push(brain.stop);
    const devices = createDevices(core);
    const awake = createAwake(core);
    const lookAgain = () => {
      dispatcher.kick();
      merging.kick();
    };
    const storage = createStorage({
      core,
      isInUse: accounts.isInUse,
      discard: id => tasks.discard(id),
      onChange: lookAgain,
      ...(overrides.storage && { options: overrides.storage }),
    });
    const resources = createResources(core, lookAgain, storage.exceededGb);
    const approvals = createApprovals(core, { changedFiles: async cwd => (await git.status(cwd)).dirty });
    const ffmpeg = findFfmpeg(platform.minimalEnv());
    const watchers = [...(overrides.watching ? [overrides.watching] : []), ...(ffmpeg === null ? [] : [watchWithFfmpeg(platform, ffmpeg, dataDir)])];
    const videos = createVideos(core, watchers, id => pictures.file(id)?.data ?? null, overrides.videos);
    const pictures = createPictures(core, videos.canSee);
    const sweepFiles = () => {
      pictures.sweep();
      videos.sweep();
    };
    const outputs = createOutputs(core);
    const runner = createRunner({
      core,
      outputs,
      providersOn: placesOf<TurnProviders>(providers, () => link?.tasks.providers ?? null),
      approvals,
      pictures,
      texts: createTextStream(store, core.clock, error => log('error', 'Live text could not be stored', describeError(error))),
      mcpUrl: () => `http://127.0.0.1:${port}/mcp`,
      onCount: agents => awake.update({ agents }),
      ...(overrides.silenceMs !== undefined && { silenceMs: overrides.silenceMs }),
      ...(overrides.commandMs !== undefined && { commandMs: overrides.commandMs }),
    });
    const gates = createGates({ platform });
    const readConfig = createConfigReader(git, gates);
    const notes = createNotes(core);
    const merging = createMerging({ core, git, committed, gates, readConfig, limits: resources.limits, helpers: () => link?.checks ?? null });
    const branchFacts = createBranchFacts(core, git);
    const pushing = createPushing(core, git);
    const work = createWork(core, git);
    const tasks = createTasks({ core, runner, git, gates, notes, brain, pictures, readConfig, merging, pushing, elsewhere: () => link?.tasks ?? null });
    /** With what linked computers lend. */
    const allLimits = () => (link ? { ...resources.limits(), helpers: link.tasks.offers(), away: link.tasks.away() } : resources.limits());
    const lead = createLead({ core, runner, tasks, notes, pictures, brain, readRules: project => readRepoRules(git, project), kick: () => dispatcher.kick(), limits: allLimits });
    /** Leaves a slot for a check that waits for one, or the next agent would always be faster. */
    const agentLimits = () => {
      const limits = allLimits();
      return { ...limits, workerSlots: Math.max(0, limits.workerSlots - merging.reservedSlots()) };
    };
    const dispatcher = createDispatcher(core, agentLimits, { lead: lead.lane, role: lead.roleLane, direct: lead.roleLane, worker: tasks.lane });
    const projects = createProjects(core, git, readConfig, lead, tasks, overrides.appFolder);
    const proposals = createProposals({
      core,
      providers,
      accounts,
      git,
      committed,
      locate: createLocate(git, readConfig),
      limits: resources.limits,
      ...(overrides.proposalMs !== undefined && { timeoutMs: overrides.proposalMs }),
      ...(overrides.scanMs !== undefined && { scanMs: overrides.scanMs }),
    });
    const cloning = createCloning(core, git);
    const installs = createInstalls({
      core,
      isInUse: name => store.read.accounts().some(({ id, provider }) => provider === name && accounts.isInUse(id)),
      release: name => providers[name].dispose(),
      onChange: name => {
        accounts.programsChanged([name]);
        lookAgain();
      },
    });
    const events = createEventHub(core, overrides.hub);

    await recover(core, approvals);
    // Only now: a Git of the last run could still have been writing.
    await cloning.start();
    await installs.start();
    if (demo) {
      undo.push(demo.removeSample);
      await demo.fill(projects);
    }

    const { createPairing, ...deviceHandlers } = devices.handlers;
    const phone = createPhone({
      core,
      port: config.phonePort ?? remotePortFor(config.port),
      // Without the agents' route: they are on this PC.
      buildServer: () => createServer({ ...serverParts, door: 'phone', mcp: () => {} }),
      createPairing: createPairing!,
      ...(overrides.phone && { options: overrides.phone }),
    });
    const home = createHome({
      core,
      port: homePortFor(config.port),
      buildServer: (tls, hosts) => createServer({ ...serverParts, door: 'home', tls, hosts, mcp: () => {} }),
      newCode: devices.newHomeCode,
      ...(overrides.home && { options: overrides.home }),
    });
    const looking = overrides.looking ? { ...overrides.looking, ownPorts: () => [port, config.phonePort ?? remotePortFor(config.port), homePortFor(config.port), linkPortFor(config.port)] } : null;
    const team = createTeam(core, tasks, notes, brain, createExplorer(core, git, committed, brain), pushing, approvals, pictures, videos, allLimits, looking);
    /** It is there also while the owner has it off, but opens nothing then. Null in a version without it, whose routes answer `unavailable`. */
    const link: Link | null = LINK_ENABLED
      ? createLink({
          core,
          git,
          gates,
          providers,
          mcpUrl: () => `http://127.0.0.1:${port}/mcp`,
          callTool: (caller, name, args, requestId) => runTool({ team, caller, name, args, requestId, timeoutMs: TOOL_TIMEOUT_MS }),
          toolsOf: team.tools,
          kick: lookAgain,
          limits: resources.limits,
          load: () => measureLoad(core, resources),
          readConfig,
          busy: { merging: merging.isBusy, pushing: pushing.isBusy },
          handoffs: lead.handoffs,
          review: merging.review.chosen,
          interrupt: projectId => store.read.runningTurns({ projectId }).forEach(({ sessionId }) => runner.stop(sessionId, 'Another computer decides about this project now')),
          ...(overrides.appFolder !== undefined && { appFolder: overrides.appFolder }),
          onWork: lent => awake.update({ lent }),
          onLending: isLending => awake.update({ isLending }),
          ...(overrides.onNewer && { onNewer: overrides.onNewer }),
          port: linkPortFor(config.port),
          defaultPort: linkPortFor(DEFAULT_PORT),
          version: VERSION,
          tailnet: createTailscale(core).addresses,
          ...(overrides.link && { options: overrides.link }),
        })
      : null;
    const serverParts: Omit<ServerParts, 'door' | 'mcp'> = {
      core,
      devices,
      events,
      pictures,
      videos,
      terminals,
      webDist: config.webDist,
      certificate: home.certificate,
      handlers: mergeHandlers(
        deviceHandlers,
        phone.handlers,
        home.handlers,
        link?.handlers ?? {},
        createMachine(core, resources, { simulated: config.demo, onPrograms: accounts.programsChanged }),
        installs.handlers,
        storage.handlers,
        projects.handlers,
        cloning.handlers,
        createOpening(core, git),
        terminals.handlers,
        createBrowsing(core, git, committed, work, brain),
        createFirstCommit(core, git, overrides.appFolder).handlers,
        proposals.handlers,
        brain.handlers,
        createRoles(core, lead, tasks),
        accounts.handlers,
        lead.handlers,
        videos.handlers,
        notes.handlers,
        tasks.handlers,
        work.handlers,
        merging.handlers,
        pushing.handlers,
        outputs.handlers,
        { ...approvals.handlers, decideApproval: tasks.decideApproval(pushing.decide(approvals.handlers.decideApproval)) },
      ),
    };
    const server = await createServer({
      ...serverParts,
      door: 'pc',
      mcp: app => void app.register(mcpRoute, { team: link ? teamOfAll(team, link.lentTeam) : team }),
    });
    undo.push(() => server.close());
    // Before it: closing waits for the requests that are still answered.
    undo.push(proposals.stop, cloning.stop, installs.stop);
    // An open socket would keep the server from closing.
    undo.push(events.stop, terminals.stop);
    await server.listen({ host: '127.0.0.1', port: config.port });
    const { port } = server.server.address() as AddressInfo;
    lock.announce({ pid: process.pid, port });
    undo.push(phone.stop);
    phone.start();
    undo.push(home.stop);
    await home.start();
    if (link) {
      undo.push(link.stop);
      await link.start();
    }

    // Last, because from here on agents run and need everything above.
    await resources.start();
    // Those of what was deleted just before the app stopped.
    sweepFiles();
    undo.push(resources.stop, startUpkeep(core, sweepFiles, notes.tidy));
    // Switching it off or on also counts for agents that already work.
    undo.push(
      store.subscribe(events => {
        if (events.some(event => event.type === 'settings.updated')) awake.update();
      }),
    );
    accounts.start();
    undo.push(() => tasks.stop(() => runner.stopAll(`${APP_NAME} was closed`)));
    tasks.start();
    undo.push(pushing.stop, merging.stop, branchFacts.stop);
    pushing.start();
    merging.start();
    branchFacts.start();
    brain.start();
    dispatcher.start();
    undo.push(dispatcher.stop, watchQuota(core), watchGoals(core), approvals.watch(), tasks.questions.watch(), tasks.review.watch());
    storage.start();
    undo.push(storage.stop);

    const built = existsSync(path.join(config.webDist, 'index.html'));
    log('info', `${APP_NAME} ${VERSION} is running on port ${port}${config.demo ? ', in demo mode with simulated agents' : ''}`);
    const webPort = config.webPort ?? (built ? port : DEV_WEB_PORT);
    return {
      port,
      newLink: () => `http://${LOCAL_HOST_NAME}:${webPort}/pair#code=${devices.newLocalCode()}`,
      working: () => {
        const names = shownMachineNames(store.read.machines());
        return {
          // A check on a helper goes on without this computer.
          own: runner.active() + store.read.runningGateRuns().filter(({ machineId }) => machineId === undefined).length,
          others: [...new Set(store.read.openRemoteJobs({ direction: 'in' }).map(({ machineId }) => names.get(machineId) ?? 'Computer'))],
        };
      },
      stop,
      store,
    };
  } catch (error) {
    await stop();
    throw error;
  }
};
