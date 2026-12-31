const SKILL_FILE = 'SKILL.md';
const MAX_SKILL_NAME = 100;

/** Per conversation. More would only be noise, and an agent could make them up. */
export const MAX_SKILLS_USED = 50;

/**
 * The skill whose instructions a file holds, named after its folder. Null for any other file. MINION's agents
 * have no skill tool: they use a skill by reading this file.
 */
export const skillOfPath = (path: string): string | null => {
  const [file, folder = ''] = path.split(/[\\/]+/).reverse();
  return file === SKILL_FILE && !['', '.', '..'].includes(folder) ? folder.slice(0, MAX_SKILL_NAME) : null;
};
