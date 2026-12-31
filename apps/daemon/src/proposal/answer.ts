import { libraryRole, roleInputSchema, roleNameFor, LEAD_ROLE, MAX_TEAM, ROLE_LIBRARY, type ProposedRole } from '@orc/contracts';
import { z } from 'zod';
import { proposed } from './rules.ts';
import { visible } from './text.ts';

/** Short enough that the owner reads all of it. */
const MAX_ADDED = 600;
const MAX_INSTRUCTIONS = 2000;
const MAX_WHY = 400;

const words = (max: number) => z.string().max(max * 2).transform(visible).pipe(z.string().max(max));
const why = words(MAX_WHY).pipe(z.string().min(1));

const fromLibrary = z.strictObject({ library: z.string(), why, added: words(MAX_ADDED).nullish() });
const ownRole = z.strictObject({
  title: words(40).pipe(roleInputSchema.shape.title),
  access: roleInputSchema.shape.access,
  instructions: words(MAX_INSTRUCTIONS).pipe(z.string().min(1)),
  why,
});
const answerSchema = z.strictObject({ roles: z.array(z.union([fromLibrary, ownRole])).min(1).max(MAX_TEAM) });

/** The JSON object in an answer, which may stand between words or in a code block although it shouldn't. */
const jsonIn = (text: string): unknown => {
  const [start, end] = [text.indexOf('{'), text.lastIndexOf('}')];
  if (start === -1 || end < start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
};

/**
 * The team in the answer of an agent, or what is wrong with it. What the agent can say about a
 * role of the library is only what it adds, so its title, access and instructions are always the
 * library's own. A role that isn't in the library can never look as if it were. An answer that is
 * wrong in one place is refused as a whole, because the owner could not tell what is missing.
 */
export const readAnswer = (text: string): ProposedRole[] | string => {
  const parsed = answerSchema.safeParse(jsonIn(text));
  if (!parsed.success) return 'The answer was not a list of roles';
  const team: ProposedRole[] = [];
  const names = ROLE_LIBRARY.map(role => role.name);
  for (const role of parsed.data.roles) {
    if ('library' in role) {
      if (!libraryRole(role.library)) return 'The answer named a role that the library does not have';
      team.push(proposed(role.library, role.why, role.added || null));
    } else {
      const { title, access, instructions } = role;
      const name = roleNameFor(title, names);
      names.push(name);
      team.push({ name, title: title.replace(/\s+/g, ' '), access, instructions, why: role.why, library: null, added: null });
    }
  }
  const titles = new Set(team.map(role => role.title.toLowerCase()));
  if (titles.size !== team.length) return 'The answer had the same role twice';
  if (team.filter(role => role.name === LEAD_ROLE).length !== 1) return 'The answer did not have exactly one Manager';
  return team.sort((a, b) => Number(b.name === LEAD_ROLE) - Number(a.name === LEAD_ROLE));
};
