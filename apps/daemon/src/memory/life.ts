import { MAX_AGENT_NOTES, MAX_NOTES, NOTE_RETIRED_MS, NOTE_UNUSED_MS, type Id, type Ms, type Note, type Reader } from '@orc/contracts';

/** An agent wrote it for this project, and the owner has not pinned it. Every other note stays until the owner deletes it. */
const canRetire = ({ projectId, author, pinned, approved }: Note): boolean => projectId !== null && author.by === 'agent' && !pinned && approved;

const missedLeast = (a: Note, b: Note): number => Number(b.isOutdated) - Number(a.isOutdated) || a.usedAt - b.usedAt || a.createdAt - b.createdAt;

/** What is due among the notes of one project: those that retire now, and those whose time to come back is over. */
export const dueNotes = (notes: readonly Note[], now: Ms): { retire: Note[]; remove: Note[] } => {
  const own = notes.filter(canRetire);
  const active = own.filter(note => note.retiredAt === null);
  const unused = active.filter(note => now - note.usedAt > NOTE_UNUSED_MS);
  const rest = active.filter(note => !unused.includes(note)).toSorted(missedLeast);
  const retired = own.filter(note => note.retiredAt !== null).toSorted((a, b) => b.retiredAt! - a.retiredAt!);
  return {
    retire: [...unused, ...rest.slice(0, Math.max(0, rest.length - MAX_AGENT_NOTES))],
    remove: retired.filter((note, i) => i >= MAX_NOTES || now - note.retiredAt! > NOTE_RETIRED_MS),
  };
};

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/**
 * Those that name a file which is another one now. What a task notes down is about its own changes, so they don't count
 * against it: they arrive in the index only after the note, with its merge.
 */
export const outdatedNotes = (read: Reader, projectId: Id, { all, changed }: { all: readonly string[]; changed: readonly string[] }, indexedBefore: Ms): Id[] => {
  if (changed.length === 0) return [];
  const notes = read.notes(projectId).filter(note => !note.isOutdated && note.files.length > 0);
  if (notes.length === 0) return [];
  const uses = new Map<string, number>();
  for (const path of new Set([...all, ...changed])) uses.set(nameOf(path), (uses.get(nameOf(path)) ?? 0) + 1);
  // "index.ts" alone can be any of them.
  const isMeant = (name: string): boolean => changed.some(path => path === name || (path.endsWith(`/${name}`) && (name.includes('/') || uses.get(name) === 1)));
  const isOwn = ({ author }: Note): boolean => {
    const task = author.by === 'agent' && author.taskId !== null ? read.task(author.taskId) : null;
    return task !== null && (task.state !== 'merged' || task.stateSince >= indexedBefore);
  };
  return notes.filter(note => !isOwn(note) && note.files.some(isMeant)).map(({ id }) => id);
};
