import type { EditorState, StateEffect } from '@codemirror/state';
import type { ErrorCode, FileTree, FoundInFiles, Id, ShownFile, SymbolPlace } from '@orc/contracts';
import { foldersAbove, isAt } from './fileTree';

/** Files that were open, and those read before anybody opens them. They appear at once, and are read again behind that. */
const MAX_AT_HAND = 12;
const MAX_RECENT = 20;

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
  /** The editor takes the focus, at this line or where it was. A new object each time, also for the same line. Null again once it is there. */
  goTo: { line: number | null } | null;
}

export interface FileSearch {
  text: string;
  matchCase: boolean;
  /** The last answer, and what it is for. */
  found: { text: string; matchCase: boolean; in: FoundInFiles; /** Asked for again. */ isOld: boolean } | null;
  /** The field is to take the focus. */
  isAsked: boolean;
}

export interface DeskState {
  tree: FileTree | null;
  /** Folders that are unfolded. */
  open: ReadonlySet<string>;
  /** Where the keys are in the tree. */
  cursor: string | null;
  files: readonly OpenFile[];
  shown: string | null;
  /** The latest first, also those that are closed again. */
  recent: readonly string[];
  /** What stands beside the open file. */
  side: 'tree' | 'search';
  search: FileSearch;
  /** Without room for both: the tree, and not the file. */
  isTreeInFront: boolean;
  /** Several places for one name, to choose from. */
  places: { name: string; places: readonly SymbolPlace[] } | null;
}

const EMPTY: DeskState = { tree: null, open: new Set(), cursor: null, files: [], shown: null, recent: [], side: 'tree', search: { text: '', matchCase: false, found: null, isAsked: false }, isTreeInFront: true, places: null };

/** With "\n" between lines, as the editor has it. */
export const plain = (file: ShownFile): ShownFile => ({ ...file, text: file.text.replace(/\r\n?/g, '\n') });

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
  private editors = new Map<string, KeptEditor>();
  /** The last used is last. */
  private readonly atHand = new Map<string, ShownFile>();
  /** The name now of what was renamed, for an editor that leaves with the old one. */
  private readonly moved = new Map<string, string>();
  private asked = 0;
  private taken = 0;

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

  /** Its number goes to `takeTree`, with what was read. */
  askTree(): number {
    return ++this.asked;
  }

  /** Not one that was asked for before the one that is here. */
  takeTree(request: number, tree: FileTree) {
    if (request < this.taken) return;
    this.taken = request;
    this.change({ tree });
  }

  search(patch: Partial<FileSearch>) {
    this.change({ search: { ...this.state.search, ...patch } });
  }

  /** The search stands beside the file and waits for what is typed. */
  askSearch() {
    this.change({ side: 'search', isTreeInFront: true, search: { ...this.state.search, isAsked: true } });
  }

  /** The keys are at this file, and the tree is unfolded down to it. */
  point(path: string) {
    this.change({ cursor: path, open: new Set([...this.state.open, ...foldersAbove(path)]) });
  }

  toggle(folder: string, isOpen: boolean) {
    const open = new Set(this.state.open);
    if (isOpen) open.add(folder);
    else open.delete(folder);
    this.change({ open, cursor: folder });
  }

  /** Puts it in front, and unfolds the tree down to it. `isEntered`: the editor takes the focus. */
  show(path: string, line: number | null = null, isEntered = line !== null) {
    const goTo = isEntered ? { line } : null;
    const { files, open, recent } = this.state;
    const file = this.atHand.get(path) ?? null;
    this.atHand.delete(path);
    this.moved.delete(path);
    const next = this.file(path)
      ? files.map(file => (file.path === path ? { ...file, goTo: goTo ?? file.goTo } : file))
      : [...files, { path, file, error: null, version: 0, isDirty: false, ask: null, goTo }];
    this.change({ files: next, shown: path, cursor: path, open: new Set([...open, ...foldersAbove(path)]), isTreeInFront: false, places: null, recent: [path, ...recent.filter(other => other !== path)].slice(0, MAX_RECENT) });
  }

  /** Its neighbour takes its place. What isn't saved is gone. */
  drop(path: string) {
    const { files, shown } = this.state;
    const index = files.findIndex(file => file.path === path);
    const left = files.filter(file => file.path !== path);
    if (files[index]?.file) this.putAtHand(path, files[index].file);
    this.editors.delete(path);
    this.change({ files: left, shown: shown === path ? ((left[index] ?? left.at(-1))?.path ?? null) : shown, isTreeInFront: this.state.isTreeInFront || left.length === 0 });
  }

  private putAtHand(path: string, file: ShownFile) {
    this.atHand.delete(path);
    this.atHand.set(path, file);
    const [oldest] = this.atHand.keys();
    if (this.atHand.size > MAX_AT_HAND) this.atHand.delete(oldest!);
  }

  /** There is something to show of it at once. */
  has(path: string): boolean {
    return this.atHand.has(path) || Boolean(this.file(path)?.file);
  }

  /** Read before it was opened. Never takes the place of what is on screen. */
  offer(path: string, read: ShownFile) {
    const open = this.file(path);
    if (!open) this.putAtHand(path, plain(read));
    else if (!open.file) this.changeFile(path, { file: plain(read), error: null, version: open.version + 1 });
  }

  /** A file or folder has another name now. What is open stays open, with what isn't saved. */
  renamed(from: string, to: string, tree: FileTree) {
    const isIt = isAt(from);
    const now = (path: string) => (isIt(path) ? `${to}${path.slice(from.length)}` : path);
    const { files, shown, cursor, open, recent } = this.state;
    for (const { path } of files) if (isIt(path)) this.moved.set(path, now(path));
    this.editors = new Map([...this.editors].map(([path, editor]) => [now(path), editor]));
    this.atHand.clear();
    this.taken = this.askTree();
    this.change({
      tree,
      files: files.map(file => ({ ...file, path: now(file.path) })),
      shown: shown && now(shown),
      cursor: cursor && now(cursor),
      open: new Set([...open].map(now)),
      recent: recent.map(now),
    });
  }

  editor(path: string): KeptEditor | undefined {
    return this.editors.get(path);
  }

  keep(name: string, editor: KeptEditor) {
    const path = this.file(name) ? name : (this.moved.get(name) ?? name);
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
