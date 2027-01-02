import { z } from 'zod';
import { APP_SLUG } from './app.ts';
import type { GateStatus } from './common.ts';
import type { DiffFile } from './git.ts';

export const CONFIG_FILE = `${APP_SLUG}.json`;

/** cmd.exe would run only the first line and report its result as the whole. */
const commandLine = z
  .string()
  .trim()
  .min(1)
  .refine(line => !/[\r\n]/.test(line), 'Use one line. Put several commands into a script');

export const gateDefSchema = z.strictObject({
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/, 'Use letters, digits, dots, dashes and underscores'),
  run: commandLine,
  timeoutSec: z.number().int().min(1).max(7200).default(900),
  /** Uses something there is only one of, such as a port or a device. Never overlaps another such gate. */
  exclusive: z.boolean().default(false),
  /** Also runs on the worker's commit, before its review. Every gate runs before the merge, whatever this says. */
  beforeReview: z.boolean().default(true),
});
export type GateDef = z.infer<typeof gateDefSchema>;

/**
 * What agents are told about how to work in a project. Whoever can change it steers every agent after
 * them, so it takes the owner's yes in each project, whatever the merge policy.
 */
export const MANUAL_PATHS = ['**/AGENTS.md', '**/AGENTS.override.md', '**/CLAUDE.md', '**/CLAUDE.local.md', '.ai/**', '**/.claude/**', '**/.agents/**', '**/.codex/**', '**/.mcp.json', '**/SKILL.md'] as const;

/** Programs that run with the rights of the owner or of the project's own servers, and sign-ins. In each project, too. */
export const ALWAYS_PROTECTED = [
  CONFIG_FILE, ...MANUAL_PATHS,
  '.github/**', '.gitea/**', '.forgejo/**', '**/.gitlab-ci.yml', '.gitlab/**', '.circleci/**', '.buildkite/**', '.woodpecker/**',
  '**/azure-pipelines*.{yml,yaml}', '**/bitbucket-pipelines.yml', '**/{.travis,.drone,.woodpecker,.appveyor,appveyor}.{yml,yaml}', '**/Jenkinsfile*',
  '**/.husky/**', '**/.githooks/**', '**/{lefthook,.lefthook}.{yml,yaml,toml,json}', '**/.pre-commit-config.{yml,yaml}', '.gitmodules',
  '**/.vscode/tasks.json', '**/.devcontainer/**', '**/.devcontainer.json',
  '**/.env*', '**/*.pem', '**/*.key', '**/id_rsa*', '**/id_ed25519*',
] as const;

/**
 * minion.json, always read from the base branch. Strict, because a misspelled key
 * would otherwise mean "no gates" without anyone noticing.
 */
export const configFileSchema = z
  .strictObject({
    $schema: z.string().optional(),
    baseBranch: z.string().trim().min(1).default('main'),
    setup: commandLine.nullable().default(null),
    setupTimeoutSec: z.number().int().min(1).max(7200).default(900),
    gates: z.array(gateDefSchema).max(20).default([]),
    protectedPaths: z.array(z.string().min(1)).default([]),
  })
  .refine(config => new Set(config.gates.map(g => g.name.toLowerCase())).size === config.gates.length, {
    path: ['gates'],
    message: 'Every gate needs its own name',
  })
  // A project may add to its protected paths, but not leave out what is dangerous in every one.
  .transform(({ $schema: _, ...config }) => ({
    ...config,
    protectedPaths: [...new Set([...ALWAYS_PROTECTED, ...config.protectedPaths])],
  }));
export type ConfigFile = z.infer<typeof configFileSchema>;

/** The parsed file. Without a file: the defaults, with no gates. */
export const projectConfigSchema = z.object({
  baseBranch: z.string(),
  setup: z.string().nullable(),
  setupTimeoutSec: z.number().int(),
  gates: z.array(gateDefSchema),
  protectedPaths: z.array(z.string()),
  /** Gate results are only proof for the config they ran with. */
  hash: z.string(),
});
export type ProjectConfig = z.infer<typeof projectConfigSchema>;

/**
 * `protected` and `gate_script_changed` mean that the owner has to approve the merge. `check_settings_changed`: the owner too, unless they
 * let a fresh review decide about it, see `ProjectRecord.freshReview`. The others inform the review. `rule_maybe_outdated` names a rule file that was not changed, although files it is about were.
 */
export const reviewFlagSchema = z.object({
  kind: z.enum(['protected', 'gate_script_changed', 'check_settings_changed', 'tests_removed', 'tests_skipped', 'rule_maybe_outdated']),
  path: z.string(),
});
export type ReviewFlag = z.infer<typeof reviewFlagSchema>;

export const isCritical = ({ kind }: ReviewFlag): boolean => kind === 'protected' || kind === 'gate_script_changed';
const isSensitive = ({ kind }: ReviewFlag): boolean => kind === 'check_settings_changed';

/**
 * An agent could make `pnpm test` always pass: through a script or its configuration, or through a
 * lockfile, because the setup of a check worktree installs from it. So these outrank every merge policy.
 */
export const needsOwnerApproval = (flags: readonly ReviewFlag[], freshReview: boolean): boolean => flags.some(flag => isCritical(flag) || (!freshReview && isSensitive(flag)));
/** Whether the passed gates alone prove too little, and a fresh review may decide in place of the owner. */
export const needsFreshReview = (flags: readonly ReviewFlag[], freshReview: boolean): boolean => freshReview && !flags.some(isCritical) && flags.some(isSensitive);

export interface GatesPort {
  /** Null (no file) gives a config without gates. Throws `invalid` with the reasons for a broken file. */
  parseConfig(json: string | null): ProjectConfig;
  /**
   * Gates run in a check worktree, see `GitPort.addCheckWorktree`, never where an agent works:
   * there it could change ignored files such as node_modules, which Git doesn't show, and make
   * every gate pass. Call it through `runGateChecked` of packages/gates.
   */
  run(
    gate: GateDef,
    options: { gateRunId: string; cwd: string; env: Record<string, string>; logPath: string; signal: AbortSignal },
  ): Promise<{ status: Exclude<GateStatus, 'running'>; exitCode: number | null; tail: string }>;
  flags(files: DiffFile[], patch: string, config: ProjectConfig): ReviewFlag[];
}
