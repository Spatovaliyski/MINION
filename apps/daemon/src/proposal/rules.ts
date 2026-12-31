import { LEAD_ROLE, libraryRole, type ProjectScan, type ProjectTrait, type ProposedRole } from '@orc/contracts';
import { traitsOfGoal } from './clues.ts';

/** How many roles are sensible: a few workers run at once, and the others only wait. */
export const ROLES_BY_SIZE: Record<ProjectScan['size'], number> = { empty: 4, small: 4, medium: 6, large: 9 };

export const proposed = (name: string, why: string, added: string | null = null): ProposedRole => {
  const role = libraryRole(name);
  if (!role) throw new Error(`The library has no role "${name}"`);
  const { title, access, instructions } = role;
  return { name, title, access, instructions: added === null ? instructions : `${instructions}\n\n${added}`, why, library: name, added };
};

const VISIBLE: readonly ProjectTrait[] = ['ui', 'mobile', 'desktop', 'game'];

/** A team by fixed rules, for when no agent is asked or none gives a usable answer. Rather too small than too large. */
export const teamFromScan = ({ size, traits }: Pick<ProjectScan, 'size' | 'traits'>, goal: string | undefined): ProposedRole[] => {
  // Where there is code, it says what the project is. A word in the goal may be about something else.
  const found = new Set([...traits, ...(goal && size === 'empty' ? traitsOfGoal(goal) : [])]);
  const has = (...any: ProjectTrait[]): boolean => any.some(trait => found.has(trait));
  const isGame = has('game');
  const team = [proposed(LEAD_ROLE, 'Every team has one. It plans the work and talks to you.')];
  const add = (name: string, why: string): void => void team.push(proposed(name, why));

  // Without any code nobody knows yet, and most projects have something to look at.
  if (has(...VISIBLE) || (size === 'empty' && !has('api', 'data'))) add('designer', 'People will see and use this, so somebody decides how it looks and works first.');
  if (isGame) add('game-developer', 'It is a game, so building it means knowing its engine.');
  else if (size === 'large' && has('ui') && has('api', 'database')) {
    add('frontend-developer', 'The project is large and has screens of its own.');
    add('backend-developer', 'The project is large and has services or data behind the screens.');
  } else add('developer', 'Builds what the tasks ask for.');
  if (size === 'empty' || size === 'small') return team;

  add('tester', has('tests') ? 'There are tests to keep up, and enough code to break.' : 'There is enough code to break, and no tests were found.');
  if (isGame) add('game-designer', 'The rules of a game of this size need somebody who keeps them together.');
  if (has('payments', 'accounts')) add('business-analyst', 'Accounts or payments come with rules that somebody has to spell out.');
  if (size === 'large') {
    if (has('payments', 'accounts')) add('security-auditor', 'It deals with logins or money.');
    if (has('infrastructure')) add('devops-engineer', 'The project brings its own infrastructure.');
  }
  return team;
};
