import { buildContextPack, rankNotes } from '@orc/brain';
import { OrcError, type Id, type Ms, type Note, type Reader, type Writer } from '@orc/contracts';
import type { Known } from '../brain/brain.ts';
import type { Core } from '../core.ts';
import { need, needMainProject, needProject } from '../emit.ts';
import type { Handlers } from '../http/routes.ts';

const DEFAULT_HITS = 8;

/** Who writes a note. The daemon works it out, an agent can't say it. */
export type AgentAuthor = Omit<Extract<Note['author'], { by: 'agent' }>, 'by'>;

export interface AgentNote {
  text: string;
  replaces?: Id | undefined;
  everywhere?: true | undefined;
}

interface Reading {
  /** An agent on another computer reads it. That one may know this project, and nothing of the others, which the notes for all projects speak of. */
  isElsewhere?: boolean;
}

export interface Notes {
  save(w: Writer, author: AgentAuthor, note: AgentNote, at: Ms): Note;
  /** Only what has a word of the query in it, best first. `total` counts all of them. */
  search(read: Reader, projectId: Id, query: string, limit?: number, options?: Reading): { notes: Note[]; total: number };
  /** What a new session should know before it starts. Null while there is neither an index nor a note. */
  contextFor(read: Reader, projectId: Id, focus: string, known: Known, now: Ms, options?: Reading): string | null;
  handlers: Handlers;
}

/** Those of the project and those for all projects, proposals included. */
const notesFor = (read: Reader, projectId: Id, { isElsewhere = false }: Reading = {}): Note[] => [...read.notes(projectId), ...(isElsewhere ? [] : read.notes(null))];

const pinnedThenNewest = (a: Note, b: Note): number => Number(b.pinned) - Number(a.pinned) || b.createdAt - a.createdAt;

/** What the team remembers between sessions and providers. */
export const createNotes = ({ store, clock, newId }: Core): Notes => {
  const saved = (w: Writer, id: Id, at: Ms): Note => {
    const note = need(w.note(id), 'note');
    w.emit({ type: 'note.saved', payload: { note }, projectId: note.projectId, at });
    return note;
  };
  const remove = (w: Writer, { id, projectId }: Note, at: Ms): void => {
    w.deleteNote(id);
    w.emit({ type: 'note.deleted', payload: { noteId: id }, projectId, at });
  };

  /** One for all projects belongs to this computer. */
  const changeable = (w: Writer, id: Id): Note => {
    const note = need(w.note(id), 'note');
    if (note.projectId !== null) needMainProject(w, note.projectId);
    return note;
  };

  const replaceable = (w: Writer, id: Id, projectId: Id): Note => {
    const note = need(w.note(id), 'note');
    if (note.projectId !== null && note.projectId !== projectId) throw new OrcError('not_found', 'This note does not exist');
    if (note.projectId === null) throw new OrcError('rule_broken', 'This note is for all projects, so only the owner can change it');
    if (note.author.by === 'owner') throw new OrcError('rule_broken', 'The owner wrote this note, so only the owner can change it');
    if (note.pinned) throw new OrcError('rule_broken', 'The owner pinned this note, so only the owner can change it');
    return note;
  };

  return {
    save: (w, author, { text, replaces, everywhere }, at) => {
      if (everywhere && replaces !== undefined) {
        throw new OrcError('rule_broken', 'A proposal for all projects cannot replace a note. Save it without `replaces`');
      }
      const isElsewhere = author.machineId !== undefined;
      // It could take away what others rely on, and nobody here has seen what it was told there.
      if (isElsewhere && replaces !== undefined) throw new OrcError('rule_broken', 'You work on another computer, so you can only add notes. Save it without `replaces`');
      // Agents tend to write the same thing down again in every session.
      const same = notesFor(w, author.projectId, { isElsewhere }).find(note => note.id !== replaces && note.text === text && (!everywhere || note.projectId === null));
      if (replaces !== undefined) remove(w, replaceable(w, replaces, author.projectId), at);
      if (same) return same;
      const id = newId();
      w.createNote({
        id,
        projectId: everywhere ? null : author.projectId,
        text,
        author: { by: 'agent', ...author },
        pinned: false,
        approved: !everywhere && !isElsewhere,
        createdAt: at,
        updatedAt: at,
      });
      return saved(w, id, at);
    },
    search: (read, projectId, query, limit = DEFAULT_HITS, options) => {
      // So far in the future that age no longer counts, and what is left of the score comes from the words.
      const hits = rankNotes(notesFor(read, projectId, options), { text: query, now: Number.MAX_SAFE_INTEGER }).filter(({ score }) => score > 1e-6);
      return { notes: hits.slice(0, limit).map(({ note }) => note), total: hits.length };
    },
    contextFor: (read, projectId, focus, known, now, options) => {
      const notes = notesFor(read, projectId, options);
      if (known.model === null && !notes.some(note => note.approved)) return null;
      return buildContextPack({ ...known, projectName: needProject(read, projectId).name, task: null, focus, notes, now }).text;
    },
    handlers: {
      listNotes: ({ query: { projectId, q } }) => {
        if (projectId !== undefined) needProject(store.read, projectId);
        const words = (q ?? '').toLowerCase().split(/\s+/).filter(word => word !== '');
        const notes = projectId === undefined ? store.read.notes(null) : notesFor(store.read, projectId).sort(pinnedThenNewest);
        return { notes: notes.filter(({ text }) => words.every(word => text.toLowerCase().includes(word))) };
      },
      createNote: ({ body: { projectId, text, pinned = false } }) => {
        if (projectId !== null) needMainProject(store.read, projectId);
        return store.tx(w => {
          const at = clock();
          const id = newId();
          w.createNote({ id, projectId, text, author: { by: 'owner' }, pinned, approved: true, createdAt: at, updatedAt: at });
          return saved(w, id, at);
        });
      },
      updateNote: ({ params: { id }, body: { text, pinned, approved } }) =>
        store.tx(w => {
          const at = clock();
          changeable(w, id);
          w.updateNote(id, { ...(text !== undefined && { text }), ...(pinned !== undefined && { pinned }), ...(approved && { approved }) }, at);
          return saved(w, id, at);
        }),
      deleteNote: ({ params: { id } }) => {
        store.tx(w => remove(w, changeable(w, id), clock()));
        return { ok: true };
      },
    },
  };
};
