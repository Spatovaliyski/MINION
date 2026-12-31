import { z } from 'zod';
import { authKindSchema, idSchema, LEAD_ROLE, providerIdSchema, roleNameSchema } from './common.ts';
import { roleInputSchema } from './roles.ts';

/** More would only wait for each other: a few workers run at once. A limit against mistakes, not a recommendation. */
export const MAX_TEAM = 20;
/** One answer of one agent. After this the team comes from the scan alone. */
export const PROPOSAL_TIMEOUT_MS = 3 * 60_000;
export const MAX_GOAL = 2000;

const { title, access, instructions } = roleInputSchema.shape;

const oneManager = (team: readonly { name: string; access: string }[]): boolean =>
  team.filter(role => role.name === LEAD_ROLE).length === 1 && team.every(role => role.name !== LEAD_ROLE || role.access === 'read');

/** The roles a new project starts with, as the owner confirmed them. They get their accounts afterwards. */
export const newTeamSchema = z
  .array(z.strictObject({ name: roleNameSchema, title, access, instructions }))
  .max(MAX_TEAM)
  .refine(team => new Set(team.map(role => role.name)).size === team.length, 'Every role needs its own name')
  .refine(oneManager, 'A team has exactly one Manager, who only reads');
export type NewTeam = z.infer<typeof newTeamSchema>;

/**
 * Whether `team` replaces an earlier role of this name that unfinished tasks still use. Those tasks can
 * have to write, so a role that only reads never does: then the earlier one stays as it was.
 */
export const takesOver = (team: readonly { name: string; access: string }[], name: string): boolean =>
  team.some(role => role.name === name && role.access === 'write');

export const PROJECT_TRAITS = [
  'ui', 'api', 'database', 'accounts', 'payments', 'tests', 'ci', 'infrastructure', 'mobile', 'desktop', 'game', 'ai', 'data', 'translations', 'docs',
] as const;
export const projectTraitSchema = z.enum(PROJECT_TRAITS);
export type ProjectTrait = z.infer<typeof projectTraitSchema>;

/** What MINION finds in the committed files of a folder by itself. Names come from the repository, so they are text of others. */
export const projectScanSchema = z.object({
  /** empty: nothing but documents and settings is committed. The others count files with code: up to 100, up to 800, more. */
  size: z.enum(['empty', 'small', 'medium', 'large']),
  files: z.number().int(),
  codeFiles: z.number().int(),
  /** Most files first. */
  languages: z.array(z.object({ language: z.string(), files: z.number().int() })),
  /** From a fixed list, never a name out of the repository. */
  frameworks: z.array(z.string()),
  traits: z.array(projectTraitSchema),
  /** Largest first, only the first ones. */
  features: z.array(z.string()),
  featureCount: z.number().int(),
  /** The first paragraph of the README, exactly as an agent gets it: known secrets are taken out. */
  intro: z.string().nullable(),
});
export type ProjectScan = z.infer<typeof projectScanSchema>;

/** `auth`: with an API key the question costs money, and that isn't counted in the account's monthly budget. */
export const proposalAccountSchema = z.object({ id: idSchema, alias: z.string(), provider: providerIdSchema, auth: authKindSchema });
export type ProposalAccount = z.infer<typeof proposalAccountSchema>;

/** The details of a scan that was given up, so that the page can say what to do instead. */
export const slowScanSchema = z.object({ reason: z.literal('too_slow') });
export type SlowScan = z.infer<typeof slowScanSchema>;

/** A role that a project at this folder had before it was removed from the app. */
export const earlierRoleSchema = z.object({
  name: roleNameSchema,
  title,
  /** Unfinished tasks use it, so it stays unless the new team takes it over. */
  hasTasks: z.boolean(),
});
export type EarlierRole = z.infer<typeof earlierRoleSchema>;

export const proposedRoleSchema = z.object({
  name: roleNameSchema,
  title,
  access,
  /** Everything the role would be told, `added` included. */
  instructions,
  why: z.string(),
  /** Its name in ROLE_LIBRARY. Null: the agent made this role up, so its access and instructions are the agent's too. */
  library: roleNameSchema.nullable(),
  /** What the agent wrote below the library's instructions. */
  added: z.string().nullable(),
});
export type ProposedRole = z.infer<typeof proposedRoleSchema>;

/**
 * no_account: none that could answer now. timeout, stopped, limit, failed: the turn ended without
 * an answer. bad_answer: it answered something that isn't a team, or tried to use a tool.
 */
export const proposalProblemSchema = z.object({
  reason: z.enum(['no_account', 'timeout', 'stopped', 'limit', 'failed', 'bad_answer']),
  /** More about it, readable. May quote the provider. */
  text: z.string().nullable(),
});
export type ProposalProblem = z.infer<typeof proposalProblemSchema>;

export const teamProposalSchema = z.object({
  /** scan: worked out by MINION's own rules, without an agent. */
  source: z.enum(['agent', 'scan']),
  roles: z.array(proposedRoleSchema),
  /** The one that was asked, also when nothing came of it. */
  account: proposalAccountSchema.nullable(),
  problem: proposalProblemSchema.nullable(),
});
export type TeamProposal = z.infer<typeof teamProposalSchema>;
