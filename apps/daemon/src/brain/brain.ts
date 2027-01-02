import { isDeepStrictEqual } from 'node:util';
import { buildGraph, buildQuery, INDEX_VERSION, rankHits, SEARCH_CANDIDATES, type ProjectModel, type RankedHit } from '@orc/brain';
import { OrcError, type BrainStatus, type GitPort, type Id, type Ms, type ProjectSearchHit, type Sha, type StoredEvent } from '@orc/contracts';
import type { CommittedFiles } from '@orc/git';
import type { Core } from '../core.ts';
import { needMainProject, needProject, startsHere } from '../emit.ts';
import type { Handlers } from '../http/routes.ts';
import { describeError } from '../log.ts';
import { outdatedNotes } from '../memory/life.ts';
import { modelOf, storedEntries, updateIndex, type StoredEntry } from './run.ts';
import { createTaskFinder } from './tasks.ts';

/** While a project is in use. The owner also commits by hand, and nothing reports that. */
const CHECK_MS: Ms = 60_000;
/** A commit that could not be indexed is tried again after this, or at once when the owner asks. */
const RETRY_MS: Ms = 10 * 60_000;
/** One holds every path of its project, and a list every entry. It is made again from the database in well under a second. */
const MAX_MODELS = 4;
const MAX_NODE_FILES = 200;
/** As many as the context pack looks at. */
const MAX_HITS = 50;

/** What the index says about the subject of a new session. */
export interface Known {
  model: ProjectModel | null;
  hits: readonly string[];
}

export interface Brain {
  /** Files with the symbols and headings that fit, best first. Throws `unavailable` before the first index. */
  search(projectId: Id, query: string, limit?: number): ProjectSearchHit[];
  /**
   * All files of a project. The same array as long as the index is the same, because what is worked out from it is kept with it.
   * Throws `unavailable` before the first index.
   */
  entries(projectId: Id): { sha: Sha; entries: readonly StoredEntry[] };
  /** For a new session. Never fails, because an agent can also work without it. Not inside a transaction: it may start a run. */
  lookUp(projectId: Id, about: string): Promise<Known>;
  /** Null before the first index: a session doesn't wait for it. */
  model(projectId: Id): Promise<ProjectModel | null>;
  /** Paths, best first. Empty before the first index. */
  hits(projectId: Id, text: string): string[];
  handlers: Handlers;
  /** From here on it follows the events of the store, so nobody has to tell it about projects, sessions or merges. */
  start(): void;
  /** Cancels the running index. Resolves when nothing uses the store or Git any more. */
  stop(): Promise<void>;
}

/** Keeps the index of every project at its base branch, one project at a time. */
export const createBrain = ({ store, clock, log }: Core, git: Pick<GitPort, 'head'>, committed: CommittedFiles): Brain => {
  /** Waiting for a run, the newest request last. */
  const wanted = new Set<Id>();
  /** `sha` is null until the run has looked where the base branch is. */
  let run: { projectId: Id; sha: Sha | null; control: AbortController } | null = null;
  let working: Promise<void> | null = null;
  let stopped = false;
  let unsubscribe = () => {};

  const checks = new Map<Id, { branch: string; at: Ms }>();
  const failures = new Map<Id, { sha: Sha | null; at: Ms }>();
  /** The last used one is last. */
  const models = new Map<Id, { name: string; model: Promise<ProjectModel | null> }>();
  const lists = new Map<Id, { sha: Sha; indexedAt: Ms | null; entries: readonly StoredEntry[] }>();
  const tasksFor = createTaskFinder(store.read, committed);

  const isThere = (projectId: Id): boolean => store.read.project(projectId)?.archivedAt === null;
  const isIndexed = (projectId: Id): boolean => store.read.brainStatus(projectId).sha !== null;

  const setStatus = (projectId: Id, patch: Partial<BrainStatus>): void => {
    if (!isThere(projectId)) return;
    const before = store.read.brainStatus(projectId);
    const status = { ...before, ...patch };
    if (isDeepStrictEqual(before, status)) return;
    store.tx(w => {
      w.saveBrainStatus(projectId, status);
      w.emit({ type: 'brain.updated', payload: { projectId, status }, projectId, at: clock() });
    });
  };

  // Runs --------------------------------------------------------------------

  const index = async (projectId: Id): Promise<void> => {
    const control = new AbortController();
    const current = { projectId, sha: null as Sha | null, control };
    run = current;
    try {
      const { name, rootPath: root, baseBranch } = needProject(store.read, projectId);
      setStatus(projectId, { state: 'indexing', error: null });
      const startedAt = performance.now();
      // Looked up now and not when it was asked for, so the newest commit wins.
      const sha = (current.sha = await git.head(root, baseBranch));
      control.signal.throwIfAborted();
      const before = store.read.brainStatus(projectId).indexedAt;
      const { model, problems, manual, stats, paths } = await updateIndex(store, committed, { projectId, projectName: name, root, sha, signal: control.signal });
      failures.delete(projectId);
      const outdated = before === null ? [] : outdatedNotes(store.read, projectId, paths, before);
      if (outdated.length > 0) store.tx(w => w.markNotes(outdated, { isOutdated: true }));
      setStatus(projectId, { state: 'ready', sha, indexedAt: clock(), error: null, problems, manual });
      remember(projectId, name, Promise.resolve(model));
      log('info', `Indexed ${name}`, { ...stats, ms: Math.round(performance.now() - startedAt) });
    } catch (error) {
      // Cancelled. After a stop the status stays at `indexing`, and the next start sees that a run is missing.
      if (control.signal.aborted) return;
      failures.set(projectId, { sha: current.sha, at: clock() });
      log(error instanceof OrcError ? 'warn' : 'error', 'A project could not be indexed', { projectId, ...describeError(error) });
      setStatus(projectId, { state: 'failed', error: error instanceof OrcError ? error.message : 'Something unexpected went wrong. The log says more' });
    } finally {
      run = null;
    }
  };

  const work = async (): Promise<void> => {
    for (;;) {
      const next = [...wanted].at(-1);
      if (next === undefined || stopped) return;
      wanted.delete(next);
      try {
        await index(next);
      } catch (error) {
        // Not even the failure could be stored.
        log('error', 'Indexing failed', describeError(error));
      }
    }
  };

  /** Requests during a run lead to one more after it. That one only reads what is new, so nothing is gained by cancelling. */
  const request = (projectId: Id): void => {
    if (stopped || !startsHere(store.read, projectId)) return;
    wanted.delete(projectId);
    wanted.add(projectId);
    setStatus(projectId, { state: 'indexing', error: null });
    working ??= work().finally(() => (working = null));
  };

  const forget = (projectId: Id): void => {
    wanted.delete(projectId);
    for (const map of [checks, failures, models, lists]) map.delete(projectId);
    if (run?.projectId === projectId) run.control.abort();
  };

  /** Asks Git where the base branch is, which is cheap, and requests a run when the index is of another commit. */
  const check = async (projectId: Id, isDue = false): Promise<void> => {
    try {
      const project = store.read.project(projectId);
      const isStarting = () => wanted.has(projectId) || (run?.projectId === projectId && run.sha === null);
      if (stopped || !project || !startsHere(store.read, projectId) || isStarting()) return;
      const { state } = store.read.brainStatus(projectId);
      // `indexing` without a run is what a crash or a stop left behind.
      if (state === 'never' || (state === 'indexing' && run?.projectId !== projectId)) return request(projectId);

      const last = checks.get(projectId);
      if (!isDue && last?.branch === project.baseBranch && clock() - last.at < CHECK_MS) return;
      checks.set(projectId, { branch: project.baseBranch, at: clock() });
      const sha = await git.head(project.rootPath, project.baseBranch);
      if (stopped || isStarting()) return;
      if (run?.projectId === projectId) {
        if (run.sha !== sha) request(projectId);
        return;
      }
      const status = store.read.brainStatus(projectId);
      // Without `manual` an earlier version of the app made it.
      if (status.sha === sha && status.state === 'ready' && status.manual !== undefined) return;
      const failed = failures.get(projectId);
      if (failed?.sha === sha && clock() - failed.at < RETRY_MS) return;
      request(projectId);
    } catch (error) {
      if (stopped) return;
      // The index stays usable. A folder that is gone shows up wherever the project is really needed.
      log('warn', 'The base branch of a project could not be checked', { projectId, ...describeError(error) });
    }
  };

  const follow = (events: StoredEvent[]): void => {
    for (const { type, payload, projectId } of events) {
      if (projectId === null) continue;
      if (type === 'project.removed') forget(projectId);
      // Also a removed one that is added again: its index was deleted.
      else if (type === 'project.created') request(projectId);
      else if (type === 'task.state' && payload.to === 'merged') request(projectId);
      else if (type === 'session.created') void check(projectId, true);
      // Agents at work, or another base branch.
      else if (type === 'turn.started' || type === 'project.updated') void check(projectId);
    }
  };

  // Models ------------------------------------------------------------------

  const remember = (projectId: Id, name: string, model: Promise<ProjectModel | null>): void => {
    models.delete(projectId);
    models.set(projectId, { name, model });
    const [oldest] = models.keys();
    if (models.size > MAX_MODELS) models.delete(oldest!);
  };

  const load = async (projectId: Id, name: string): Promise<ProjectModel | null> => {
    const model = await modelOf(name, storedEntries(store.read, projectId));
    if (!model && run?.projectId !== projectId) request(projectId);
    return model;
  };

  const modelFor = async (projectId: Id): Promise<ProjectModel | null> => {
    const { name } = needProject(store.read, projectId);
    void check(projectId);
    if (!isIndexed(projectId)) return null;
    const known = models.get(projectId);
    const model = known?.name === name ? known.model : load(projectId, name);
    // Before waiting, so that a run which ends meanwhile puts its newer one on top.
    remember(projectId, name, model);
    const dropIt = () => {
      if (models.get(projectId)?.model === model) models.delete(projectId);
    };
    return model.then(
      found => {
        if (!found) dropIt();
        return found;
      },
      (error: unknown) => {
        dropIt();
        throw error;
      },
    );
  };

  // Search ------------------------------------------------------------------

  const find = (projectId: Id, text: string, limit: number): RankedHit[] => {
    needProject(store.read, projectId);
    void check(projectId);
    const query = isIndexed(projectId) ? buildQuery(text) : null;
    if (!query) return [];
    const rows = store.read
      .searchBrain(projectId, query.match, SEARCH_CANDIDATES)
      .map(({ entry, score }) => ({ entry: entry as StoredEntry, bm25: score }))
      .filter(({ entry }) => entry.version === INDEX_VERSION);
    return rankHits(query, rows, limit);
  };

  const notIndexed = () => new OrcError('unavailable', 'This project has not been indexed yet, so it cannot be searched. Look at its files instead');

  const entriesOf: Brain['entries'] = projectId => {
    needProject(store.read, projectId);
    void check(projectId);
    const { sha, indexedAt } = store.read.brainStatus(projectId);
    if (sha === null) throw notIndexed();
    const known = lists.get(projectId);
    const isSame = known?.sha === sha && known.indexedAt === indexedAt;
    const list = isSame ? known : { sha, indexedAt, entries: storedEntries(store.read, projectId).filter(({ version }) => version === INDEX_VERSION) };
    lists.delete(projectId);
    lists.set(projectId, list);
    const [oldest] = lists.keys();
    if (lists.size > MAX_MODELS) lists.delete(oldest!);
    return list;
  };

  const hitsFor: Brain['hits'] = (projectId, text) => find(projectId, text, MAX_HITS).map(({ path }) => path);

  const toHit = ({ path, symbols, headings }: RankedHit): ProjectSearchHit => ({
    path,
    matches: [...symbols.map(({ name, line }) => ({ text: name, line })), ...headings.map(({ text, line }) => ({ text, line }))],
  });

  return {
    search: (projectId, query, limit = 20) => {
      const hits = find(projectId, query, limit).map(toHit);
      if (!isIndexed(projectId)) throw notIndexed();
      return hits;
    },
    entries: entriesOf,
    lookUp: async (projectId, about) => {
      try {
        return { model: await modelFor(projectId), hits: hitsFor(projectId, about) };
      } catch (error) {
        log('warn', 'A session starts without the project index', { projectId, ...describeError(error) });
        return { model: null, hits: [] };
      }
    },
    model: modelFor,
    hits: hitsFor,

    handlers: {
      projectGraph: async ({ params: { id } }) => {
        const model = await modelFor(id);
        return { status: store.read.brainStatus(id), graph: model && buildGraph(model) };
      },
      brainNode: async ({ params: { id, node: nodeId } }) => {
        const project = needProject(store.read, id);
        const model = await modelFor(id);
        const graph = model && buildGraph(model);
        const node = graph?.nodes.find(({ id: other, kind }) => other === nodeId && kind !== 'root');
        if (!graph || !node) throw new OrcError('not_found', 'This feature or skill does not exist any more');
        const files = model.features.find(feature => feature.id === nodeId)?.files ?? model.skills.filter(skill => skill.id === nodeId).map(skill => skill.path);
        const related = graph.edges.flatMap(({ kind, source, target }) =>
          kind === 'part' ? [] : source === nodeId ? [target] : target === nodeId ? [source] : [],
        );
        const { sha } = store.read.brainStatus(id);
        return {
          node,
          files: files.slice(0, MAX_NODE_FILES),
          related: [...new Set(related)],
          taskIds: sha === null ? [] : await tasksFor(project, sha, files),
        };
      },
      // The page shows the state of the index beside it, so an empty answer is enough before the first one.
      searchProject: ({ params: { id }, query: { q, limit } }) => ({ hits: find(id, q, limit).map(toHit) }),
      reindex: ({ params: { id } }) => {
        needMainProject(store.read, id);
        request(id);
        return { ok: true };
      },
    },

    start: () => {
      unsubscribe = store.subscribe(follow);
      void (async () => {
        for (const { id } of store.read.projects()) await check(id, true);
      })();
    },
    stop: async () => {
      stopped = true;
      unsubscribe();
      wanted.clear();
      run?.control.abort();
      await working;
    },
  };
};
