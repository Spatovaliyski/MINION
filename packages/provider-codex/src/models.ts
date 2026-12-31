import { AUTO_MODEL, effortSchema, MAX_EFFORT_LEVELS, modelInfoSchema, OrcError, readableEffort, type EffortLevel, type ModelInfo } from '@orc/contracts';
import { record, text, type Json } from './protocol.ts';
import type { AppServer } from './server.ts';

/** Far more than Codex lists. The Manager reads all of them on the board. */
const MAX_MODELS = 50;
/** Codex answers with everything at once today. */
const MAX_PAGES = 5;
const NAME_LENGTH = 100;
const DESCRIPTION_LENGTH = 500;
const LEVEL_DESCRIPTION_LENGTH = 200;

/** One line without control characters, cut if it is too long. Empty when it isn't a text. */
const lineOf = (value: unknown, maxLength: number): string => (text(value) ?? '').slice(0, maxLength).replace(/[\p{C}\s]+/gu, ' ').trim();

/** Codex reports ids and a description. This name isn't its id: https://developers.openai.com/codex/models */
const LEVEL_NAMES = new Map([['xhigh', 'Extra High']]);

/** Undefined when Codex doesn't say which levels a model takes. */
const effortsOf = ({ supportedReasoningEfforts, defaultReasoningEffort }: Json): EffortLevel[] | undefined => {
  if (!Array.isArray(supportedReasoningEfforts)) return undefined;
  const levels = new Map<string, EffortLevel>();
  for (const entry of supportedReasoningEfforts.map(record)) {
    const id = effortSchema.safeParse(entry.reasoningEffort).data;
    if (id === undefined || levels.has(id) || levels.size >= MAX_EFFORT_LEVELS) continue;
    const description = lineOf(entry.description, LEVEL_DESCRIPTION_LENGTH);
    levels.set(id, { id, name: LEVEL_NAMES.get(id) ?? readableEffort(id), ...(description && { description }), ...(id === defaultReasoningEffort && { mark: 'default' as const }) });
  }
  return [...levels.values()];
};

const readModel = (entry: Json): ModelInfo | null => {
  // `model` is what a thread takes. `id` only names the entry, although both are the same today.
  const given = text(entry.model) ?? text(entry.id);
  const id = lineOf(given, NAME_LENGTH);
  // A cut or cleaned id would name another model, or none.
  if (id !== given || id === AUTO_MODEL) return null;
  const efforts = effortsOf(entry);
  const model = {
    ...(efforts && { efforts }),
    id,
    name: lineOf(entry.displayName, NAME_LENGTH) || id,
    description: lineOf(entry.description, DESCRIPTION_LENGTH),
    isDefault: entry.isDefault === true,
  };
  return modelInfoSchema.safeParse(model).data ?? null;
};

/** 'gpt-6.1-sol' is version 6.1 of the line 'sol'. */
const VERSIONED = /^gpt-(\d+)(?:\.(\d+))?-([a-z]+)$/;

/** The line of a model and its place in it. Null for a name of another kind. */
const releaseOf = (id: string): { line: string; version: number } | null => {
  const [, major, minor, line] = VERSIONED.exec(id) ?? [];
  return line ? { line, version: Number(major) * 100 + Number(minor ?? 0) } : null;
};

/** Codex names what to use in place of an old model, but not for the one just before the newest. So a newer one of the same line counts too. */
const isReplaced = (id: string, upgrade: string | null, ids: readonly string[]): boolean => {
  if (upgrade !== null && upgrade !== id && ids.includes(upgrade)) return true;
  const own = releaseOf(id);
  return own !== null && ids.map(releaseOf).some(other => other?.line === own.line && other.version > own.version);
};

/** The entries of `model/list`. Null when nothing in them can be understood. */
export const readModels = (entries: readonly unknown[]): ModelInfo[] | null => {
  const listed = entries.map(record).filter(({ hidden }) => hidden !== true);
  const models = new Map<string, ModelInfo>();
  const upgrades = new Map<string, string | null>();
  for (const entry of listed) {
    const model = readModel(entry);
    if (!model || models.has(model.id) || models.size >= MAX_MODELS) continue;
    models.set(model.id, model);
    upgrades.set(model.id, text(entry.upgrade));
  }
  if (models.size === 0 && listed.length > 0) return null;
  const standard = [...models.values()].find(({ isDefault }) => isDefault);
  const ids = [...models.keys()];
  return [...models.values()].map(model => ({
    ...model,
    isDefault: model === standard,
    ...(model !== standard && isReplaced(model.id, upgrades.get(model.id) ?? null, ids) && { isOlder: true }),
  }));
};

export const askModels = async ({ rpc }: AppServer): Promise<ModelInfo[]> => {
  const unreadable = () => new OrcError('unavailable', 'Codex did not say which models this account has');
  const entries: unknown[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer: Json = record(await rpc.call('model/list', { cursor }));
    if (!Array.isArray(answer.data)) throw unreadable();
    entries.push(...answer.data);
    cursor = text(answer.nextCursor);
    if (cursor === null) break;
  }
  const models = readModels(entries);
  if (models === null) throw unreadable();
  return models;
};

/** What a new thread gets when nobody chooses: the one in the account's config.toml, else Codex's default. */
export const askUsualModel = async (server: AppServer): Promise<string | null> => {
  const { config } = record(await server.rpc.call('config/read', { includeLayers: false }));
  return text(record(config).model) ?? (await askModels(server)).find(({ isDefault }) => isDefault)?.id ?? null;
};
