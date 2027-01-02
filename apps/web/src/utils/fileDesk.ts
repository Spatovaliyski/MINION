import type { EditorState, StateEffect } from '@codemirror/state';
import type { ErrorCode, FileTree, Id, ShownFile, SymbolPlace } from '@orc/contracts';
import { foldersAbove } from './fileTree';

/** Of a file's editor, so that it goes on where it was: with its text, its cursor and what can be undone. */
export interface KeptEditor {
  state: EditorState;
  scroll: StateEffect<unknown> | null;
  /** Of the file whose text it has. */
  version: number;
}

export interface OpenFile {
  path: string;
  /** Null until it has been read. Its text has "\n" between lines. */
  file: ShownFile | null;
  error: ErrorCode | null;
  /** Goes up when the text was read anew and is another one. Not when it was saved. */
  version: number;
  isDirty: boolean;
  /** What the owner has to decide. changed: somebody else wrote the file, which now has this hash. */
  ask: { kind: 'changed'; hash: string } | { kind: 'close' } | null;
  /** Where to go to. A new object each time, also for the same line. */
  goTo: { line: number } | null;
}

export interface DeskState {
  tree: FileTree | null;
  /** Folders that are unfolded. */
  open: ReadonlySet<string>;
  /** Where the keys are in the tree. */
  cursor: string | null;
  files: readonly OpenFile[];
  shown: string | null;
  /** Without room for both: the tree, and not the file. */
  isTreeInFront: boolean;
  /** Several places for one name, to choose from. */
  places: { name: string; places: readonly SymbolPlace[] } | null;
}

const EMPTY: DeskState = { tree: null, open: new Set(), cursor: null, files: [], shown: null, isTreeInFront: true, places: null };

const withUnsaved = new Set<FileDesk>();
/** The browser then asks before it leaves the page. */
const askFirst = (event: BeforeUnloadEvent) => event.preventDefault();

/**
 * The files of a project, or of a task, that the owner has open. Lasts as long as the page, because the panel around it
 * comes and goes. What isn't saved is only here.
 */
export class FileDesk {
  private state = EMPTY;
  private readonly listeners = new Set<() => void>();
  private readonly editors = new Map<string, KeptEditor>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly read = (): DeskState => this.state;

  change(patch: Partial<DeskState>) {
    this.state = { ...this.state, ...patch };
    if (this.state.files.some(({ isDirty }) => isDirty)) withUnsaved.add(this);
    else withUnsaved.delete(this);
    if (withUnsaved.size > 0) window.addEventListener('beforeunload', askFirst);
    else window.removeEventListener('beforeunload', askFirst);
    for (const listener of this.listeners) listener();
  }

  file(path: string): OpenFile | undefined {
    return this.state.files.find(file => file.path === path);
  }

  changeFile(path: string, patch: Partial<OpenFile>) {
    if (this.file(path)) this.change({ files: this.state.files.map(file => (file.path === path ? { ...file, ...patch } : file)) });
  }

  toggle(folder: string, isOpen: boolean) {
    const open = new Set(this.state.open);
    if (isOpen) open.add(folder);
    else open.delete(folder);
    this.change({ open, cursor: folder });
  }

  /** Puts it in front, and unfolds the tree down to it. */
  show(path: string, line: number | null = null) {
    const goTo = line === null ? null : { line };
    const { files, open } = this.state;
    const next = this.file(path)
      ? files.map(file => (file.path === path ? { ...file, goTo: goTo ?? file.goTo } : file))
      : [...files, { path, file: null, error: null, version: 0, isDirty: false, ask: null, goTo }];
    this.change({ files: next, shown: path, cursor: path, open: new Set([...open, ...foldersAbove(path)]), isTreeInFront: false, places: null });
  }

  /** Its neighbour takes its place. What isn't saved is gone. */
  drop(path: string) {
    const { files, shown } = this.state;
    const index = files.findIndex(file => file.path === path);
    const left = files.filter(file => file.path !== path);
    this.editors.delete(path);
    this.change({ files: left, shown: shown === path ? ((left[index] ?? left.at(-1))?.path ?? null) : shown, isTreeInFront: this.state.isTreeInFront || left.length === 0 });
  }

  editor(path: string): KeptEditor | undefined {
    return this.editors.get(path);
  }

  keep(path: string, editor: KeptEditor) {
    // It can be closed before its editor is gone.
    if (!this.file(path)) return;
    this.editors.set(path, editor);
    this.compare(path);
  }

  /** As it is in the editor now, saved or not. */
  text(path: string): string {
    return this.editors.get(path)?.state.doc.toString() ?? this.file(path)?.file?.text ?? '';
  }

  /** Puts a new file under what is in the editor, which stays as it is. */
  saved(path: string, text: string, hash: string) {
    const file = this.file(path)?.file;
    if (!file) return;
    this.changeFile(path, { file: { ...file, text, hash }, ask: null });
    this.compare(path);
  }

  private compare(path: string) {
    const open = this.file(path);
    const doc = this.editors.get(path)?.state.doc;
    const text = open?.file?.text;
    if (!open || !doc || text === undefined) return;
    const isDirty = doc.length !== text.length || doc.toString() !== text;
    if (isDirty !== open.isDirty) this.changeFile(path, { isDirty });
  }
}

const desks = new Map<string, FileDesk>();

export const deskOf = (projectId: Id, taskId: Id | null): FileDesk => {
  const key = `${projectId} ${taskId ?? ''}`;
  const desk = desks.get(key) ?? new FileDesk();
  desks.set(key, desk);
  return desk;
};

/** For tests, which share the page. */
export const clearDesks = () => {
  desks.clear();
  withUnsaved.clear();
  window.removeEventListener('beforeunload', askFirst);
};
