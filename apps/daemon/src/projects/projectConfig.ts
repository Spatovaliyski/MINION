import { CONFIG_FILE, OrcError, type GatesPort, type GitPort, type ProjectConfig, type ProjectConfigSummary, type ProjectRecord } from '@orc/contracts';

export interface ReadConfig {
  found: boolean;
  /** Null when the file is broken. */
  config: ProjectConfig | null;
  error: string | null;
}

export type ConfigReader = (project: Pick<ProjectRecord, 'rootPath' | 'baseBranch'>) => Promise<ReadConfig>;

/** Reads minion.json as committed on the base branch, never from a folder an agent works in. */
export const createConfigReader =
  (git: Pick<GitPort, 'head' | 'readFileAt'>, { parseConfig }: Pick<GatesPort, 'parseConfig'>): ConfigReader =>
  async ({ rootPath, baseBranch }) => {
    const text = await git.readFileAt(rootPath, await git.head(rootPath, baseBranch), CONFIG_FILE);
    const found = text !== null;
    try {
      const config = parseConfig(text);
      // The schema's own default is "main". A file that names no branch must not move the project to one it doesn't have.
      const named = found && (JSON.parse(text.replace(/^\uFEFF/, '')) as { baseBranch?: unknown }).baseBranch !== undefined;
      return { found, config: named ? config : { ...config, baseBranch }, error: null };
    } catch (error) {
      if (error instanceof OrcError && error.code === 'invalid') return { found, config: null, error: error.message };
      throw error;
    }
  };

export const summaryOf = ({ found, config, error }: ReadConfig): ProjectConfigSummary => ({
  found,
  gates: config?.gates.map(gate => gate.name) ?? [],
  hash: found ? (config?.hash ?? null) : null,
  error,
});
