/** The end of a path is what tells folders apart. */
export const endOfPath = (path: string): string => {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.length > 1 ? `…/${parts.at(-1)}` : path;
};

/** MINION's branches have the id of the task before its title, which would leave no room for that. */
export const shortBranch = (branch: string): string => branch.replace(/^minion\/[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}-/, '');
