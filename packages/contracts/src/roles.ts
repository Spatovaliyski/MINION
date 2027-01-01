import { z } from 'zod';
import type { AuthKind, ProviderId, RoleAccess } from './common.ts';
import { idSchema, LEAD_ROLE, roleAccessSchema, roleNameSchema } from './common.ts';
import { effortChoiceSchema, modelChoiceSchema } from './models.ts';

export const roleBindingSchema = z.strictObject({
  accountId: idSchema,
  /** 0 is preferred. */
  rank: z.number().int().min(0).max(20),
  /** Chosen per account, because the accounts of a role can be from different providers. */
  model: modelChoiceSchema,
  /** Left out: as the provider usually does. Counts only where the model takes it, see `effortFor`. */
  effort: effortChoiceSchema.optional(),
});
export type RoleBinding = z.infer<typeof roleBindingSchema>;

const bindingsSchema = z
  .array(roleBindingSchema)
  .max(10)
  .refine(list => new Set(list.map(b => b.accountId)).size === list.length, 'An account can serve a role only once')
  .refine(list => new Set(list.map(b => b.rank)).size === list.length, 'Every account needs its own rank');

/**
 * To whom a role answers. The Manager gives work to those below it, answers their questions and
 * reviews what they made. For the others the owner does all of that.
 */
export const reportsToSchema = z.enum(['lead', 'owner']);
export type ReportsTo = z.infer<typeof reportsToSchema>;

/** The roles that this one may ask directly. The Manager is none of them: a worker always has it, or the owner, to ask. */
export const contactsSchema = z
  .array(roleNameSchema.refine(name => name !== LEAD_ROLE, 'The Manager is asked in another way'))
  .max(50)
  .refine(list => new Set(list).size === list.length, 'Every role only once');

/** Saved as a whole: the bindings replace the earlier ones. */
export const roleInputSchema = z.strictObject({
  /** What people see. The name stays the same when the title changes. */
  title: z.string().trim().min(1).max(40),
  access: roleAccessSchema,
  instructions: z.string().max(20_000),
  bindings: bindingsSchema,
  /** Left out: as it was, or the Manager for a new role. Means nothing for the lead. */
  reportsTo: reportsToSchema.optional(),
  /** Left out: as it was, or nobody for a new role. */
  contacts: contactsSchema.optional(),
  /**
   * False: switched off by the owner. It gets no new task, starts no turn and can't be asked, and what it
   * has already waits. A turn that runs goes on to its end. Left out: as it was, or true for a new role.
   * The lead can't be switched off.
   */
  active: z.boolean().optional(),
});
export type RoleInput = z.infer<typeof roleInputSchema>;

export const roleSchema = z
  .object({ projectId: idSchema, name: roleNameSchema, ...roleInputSchema.shape, reportsTo: reportsToSchema, contacts: contactsSchema, active: z.boolean() })
  .refine(role => role.name !== LEAD_ROLE || role.access === 'read', {
    path: ['access'],
    message: 'The lead can only read and delegate',
  });
export type Role = z.infer<typeof roleSchema>;

/** The Manager can't give it work, answer it or review it. */
export const isOwnersRole = (role: Pick<Role, 'name' | 'reportsTo'> | null | undefined): boolean =>
  role !== null && role !== undefined && role.name !== LEAD_ROLE && role.reportsTo === 'owner';

/** Whom a role may ask now, so none that is switched off. A listed role can be missing, for example in a team that was copied half way. */
export const contactsOf = (role: Pick<Role, 'name' | 'contacts'>, roles: readonly Role[]): Role[] =>
  roles.filter(({ name, active }) => active && name !== LEAD_ROLE && name !== role.name && role.contacts.includes(name));

/**
 * A role has at most one subscription and one API key per provider. Moving work from an
 * exhausted subscription to a second one would get round the provider's limits.
 * Returns the first clash, or null.
 */
export const bindingClash = <A extends { provider: ProviderId; auth: AuthKind }>(accounts: readonly A[]): [A, A] | null => {
  const seen = new Map<string, A>();
  for (const account of accounts) {
    const key = `${account.provider}/${account.auth}`;
    const earlier = seen.get(key);
    if (earlier) return [earlier, account];
    seen.set(key, account);
  }
  return null;
};

/** A ready-made role. The owner can change everything about it after it was added. */
export interface RoleTemplate {
  name: string;
  title: string;
  access: RoleAccess;
  instructions: string;
}

/** What is saved for a role that is new in a project. The owner chooses its accounts afterwards. */
export const newRole = ({ title, access, instructions }: Omit<RoleTemplate, 'name'>): RoleInput => ({ title, access, instructions, bindings: [] });

/** Every new project starts with these, in this order. */
export const TEAM_TEMPLATE: readonly RoleTemplate[] = [
  {
    name: LEAD_ROLE,
    title: 'Manager',
    access: 'read',
    instructions: `Turn the owner's goal into the smallest set of tasks that reaches it, and give each to the role that fits.
Give the Designer a task only when the look or the flow is still undecided and more than one screen depends on it.
Tell the owner in plain words what you planned and what is stuck. Keep it short.`,
  },
  {
    name: 'designer',
    title: 'Designer',
    access: 'write',
    instructions: `You decide how things look and work before they are built: layout, wording, states, and use by keyboard and on a phone.
Look at the existing screens and styles first and stay consistent with them.
Write your result into the project as short design notes, with a mock-up where a picture says more. Name exact sizes, colours and texts, so that a developer has nothing to guess.
Don't build the feature itself unless the task says so.`,
  },
  {
    name: 'developer',
    title: 'Developer',
    access: 'write',
    instructions: `You build what the task asks for. Follow the repository's own style rules. Where there are none, follow the style of the code around it.
Read the design notes the task names before you start.
Add or adapt tests for what you change. Prefer a small, complete change to a large one.`,
  },
  {
    name: 'tester',
    title: 'Tester',
    access: 'write',
    instructions: `You find out whether something really works, and prove it with tests that would fail without it.
Try the cases nobody thought of: empty, very long, twice at once, cancelled half way, without a connection.
Report what you ran and what came out. Fix tests, not the product, unless the task says so.`,
  },
];
