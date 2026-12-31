/** One thing that the command search offers. */
export interface Command {
  id: string;
  label: string;
  /** Where it belongs, or what it is. Searched too. */
  hint: string;
  run: () => void;
}

/** How well a command answers what was typed: the lower the better, null if not at all. */
const rankOf = ({ label, hint }: Command, words: readonly string[]): number | null => {
  const name = label.toLowerCase();
  if (name.startsWith(words.join(' '))) return 0;
  if (words.every(word => name.includes(word))) return 1;
  const all = `${name} ${hint.toLowerCase()}`;
  return words.every(word => all.includes(word)) ? 2 : null;
};

/** Every word has to be there. Matches by name come before those that need the hint, else the order stays. */
export const matching = (commands: readonly Command[], query: string): readonly Command[] => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return commands;
  return commands
    .flatMap(command => {
      const rank = rankOf(command, words);
      return rank === null ? [] : [{ command, rank }];
    })
    .sort((a, b) => a.rank - b.rank)
    .map(({ command }) => command);
};
