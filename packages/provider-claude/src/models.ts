import { AUTO_MODEL, effortSchema, MAX_EFFORT_LEVELS, modelInfoSchema, readableEffort, type EffortLevel, type ModelInfo } from '@orc/contracts';

/** Far more than Claude Code lists. The Manager reads all of them on the board. */
const MAX_MODELS = 50;
const NAME_LENGTH = 100;
const DESCRIPTION_LENGTH = 500;
/** The entry that only means "nobody has chosen". The owner chooses that by choosing no model. */
const NO_CHOICE = 'default';

/**
 * Claude Code lists only the newest model of each line, but it also takes the full name of an older
 * one. These are the ones that Anthropic runs without an end in sight, newest first:
 * https://platform.claude.com/docs/en/about-claude/model-deprecations
 * The newest are here too, so each joins the older ones once Claude Code lists what follows it.
 */
const RELEASES = new Map([
  ['opus', ['5-6', '5-5', '5', '4-8', '4-7', '4-6']],
  ['fable', ['5-2', '5-1', '5']],
  ['sonnet', ['5-6', '5-5', '5', '4-6']],
  ['haiku', ['5-5', '4-5']],
]);
const FULL_NAME = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?(?:\[1m\])?$/;

interface Release {
  line: string;
  /** 406 for 4.6, so that they can be compared. */
  version: number;
  name: string;
}

/** What a full name says. Null for an alias, and for a name of another kind. */
const releaseOf = (fullName: unknown): Release | null => {
  const [, line, major, minor] = (typeof fullName === 'string' && FULL_NAME.exec(fullName)) || [];
  if (!line || !major) return null;
  return { line, version: Number(major) * 100 + Number(minor ?? 0), name: `${line.charAt(0).toUpperCase()}${line.slice(1)} ${major}${minor ? `.${minor}` : ''}` };
};

/** The name of a model by its full name, such as an answer carries it. Null when it isn't one of Anthropic's. */
export const modelNameOf = (fullName: string): string | null => releaseOf(fullName)?.name ?? null;

/**
 * Claude Code reports only ids. These are the names in the effort menu of Anthropic's own apps, which the help spells
 * out as "Extra high": https://support.claude.com/en/articles/8664678. Any other level is shown by its id.
 */
const LEVEL_NAMES = new Map([
  ['low', 'Low'],
  ['medium', 'Medium'],
  ['high', 'High'],
  ['xhigh', 'Extra'],
  ['max', 'Max'],
]);

/**
 * The recommended level of a model is its default, says the same page. Which one that is, by model:
 * https://code.claude.com/docs/en/model-config#adjust-effort-level (December 2026). Null for a model it doesn't name.
 */
const recommendedFor = ({ line, version }: Release): string | null => {
  if ((line === 'opus' || line === 'sonnet') && version >= 505) return 'medium';
  if ((line === 'fable' && version === 502) || (line === 'haiku' && version === 505)) return 'medium';
  if (line === 'opus' && version === 407) return 'xhigh';
  return (line === 'fable' && version < 502) || ((line === 'opus' || line === 'sonnet') && version >= 406) ? 'high' : null;
};

const levelsFrom = (ids: readonly string[], release: Release | null): EffortLevel[] => {
  const recommended = release && recommendedFor(release);
  return [...new Set(ids)].slice(0, MAX_EFFORT_LEVELS).map(id => ({ id, name: LEVEL_NAMES.get(id) ?? readableEffort(id), ...(id === recommended && { mark: 'recommended' as const }) }));
};

/** As Anthropic documents them, because Claude Code says it only for the models it lists. */
const effortsSince = (version: number): string[] => {
  if (version >= 407) return ['low', 'medium', 'high', 'xhigh', 'max'];
  return version === 406 ? ['low', 'medium', 'high', 'max'] : [];
};

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});

/** One line without control characters, cut if it is too long. Empty when it isn't a text. */
const lineOf = (value: unknown, maxLength: number): string =>
  typeof value === 'string' ? value.slice(0, maxLength).replace(/[\p{C}\s]+/gu, ' ').trim() : '';

/** Undefined when Claude Code doesn't say which levels a model takes. */
const effortsOf = ({ supportsEffort, supportedEffortLevels, resolvedModel }: Record<string, unknown>, saysEffort: boolean): EffortLevel[] | undefined => {
  // Where it is said at all, leaving it out means none.
  if (supportsEffort !== true) return saysEffort ? [] : undefined;
  if (!Array.isArray(supportedEffortLevels)) return undefined;
  return levelsFrom(supportedEffortLevels.flatMap(level => effortSchema.safeParse(level).data ?? []), releaseOf(resolvedModel));
};

const readModel = ({ value, displayName, description, resolvedModel }: Record<string, unknown>, isDefault: boolean, efforts: EffortLevel[] | undefined): ModelInfo | null => {
  const id = lineOf(value, NAME_LENGTH);
  // A cut or cleaned id would name another model, or none.
  if (id !== value || id === AUTO_MODEL) return null;
  const given = lineOf(displayName, NAME_LENGTH);
  // "Opus" alone would not tell it from the older ones.
  const release = releaseOf(resolvedModel);
  const name = release?.line === given.toLowerCase() ? release.name : given || id;
  const model = { id, name, description: lineOf(description, DESCRIPTION_LENGTH), isDefault, ...(efforts && { efforts }) };
  return modelInfoSchema.safeParse(model).data ?? null;
};

/** The older models of the lines that this account has. */
const olderModels = (newest: ReadonlyMap<string, number>, saysEffort: boolean): ModelInfo[] =>
  [...newest].flatMap(([line, version]) =>
    (RELEASES.get(line) ?? []).flatMap(number => {
      const id = `claude-${line}-${number}`;
      const release = releaseOf(id);
      if (!release || release.version >= version) return [];
      return [{ id, name: release.name, description: '', isDefault: false, isOlder: true, ...(saysEffort && { efforts: levelsFrom(effortsSince(release.version), release) }) }];
    }),
  );

/** The answer of `supportedModels`, and the older models that go with it. Null when nothing in it can be understood. */
export const readModels = (reply: unknown): ModelInfo[] | null => {
  if (!Array.isArray(reply)) return null;
  const entries = reply.map(record);
  const listed = entries.filter(({ value }) => value !== NO_CHOICE);
  const standard = entries.find(({ value }) => value === NO_CHOICE)?.resolvedModel;
  // Two entries can lead to the same model, such as an alias and its full name. Then nobody knows which one is meant.
  const matches = typeof standard === 'string' ? listed.filter(({ resolvedModel }) => resolvedModel === standard) : [];

  const saysEffort = entries.some(({ supportsEffort }) => supportsEffort !== undefined);

  const models = new Map<string, ModelInfo>();
  const releases = new Map<string, Release>();
  const newest = new Map<string, number>();
  for (const entry of listed) {
    const model = readModel(entry, matches.length === 1 && matches[0] === entry, effortsOf(entry, saysEffort));
    if (!model || models.has(model.id) || models.size >= MAX_MODELS) continue;
    models.set(model.id, model);
    const release = releaseOf(entry.resolvedModel ?? entry.value);
    if (!release) continue;
    releases.set(model.id, release);
    newest.set(release.line, Math.max(newest.get(release.line) ?? 0, release.version));
  }
  if (models.size === 0 && listed.length > 0) return null;

  const isReplaced = ({ id, isDefault }: ModelInfo): boolean => {
    const release = releases.get(id);
    return !isDefault && release !== undefined && release.version < (newest.get(release.line) ?? 0);
  };
  const own = [...models.values()].map(model => (isReplaced(model) ? { ...model, isOlder: true } : model));
  // One that Claude Code lists itself stays as it says.
  const known = new Set([...releases.values()].map(({ name }) => name));
  return [...own, ...olderModels(newest, saysEffort).filter(({ id, name }) => !models.has(id) && !known.has(name))];
};
