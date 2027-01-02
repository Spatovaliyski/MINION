import { OrcError, savedFileSchema, type ChangedTree, type ErrorCode, type Id, type ShownFile } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import { useErrorToast } from 'hooks/useErrorToast';
import { useToast } from 'hooks/useToast';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { ProjectsService } from 'services/Projects';
import { deskOf, plain, type DeskState, type FileDesk } from 'utils/fileDesk';
import { isAt } from 'utils/fileTree';

const SAVE_MESSAGES = { not_found: 'files.save_failed.gone', rule_broken: 'files.save_failed.refused', unavailable: 'files.save_failed.held' };

const codeOf = (error: unknown): ErrorCode => (error instanceof OrcError ? error.code : 'internal');

/**
 * The files of a project, or of the work of a task: their tree, those that are open, and saving them. What is on screen stays
 * while it is read again, and what the owner has typed is never replaced by it. It is read again when `occasion` changes.
 */
export const useFileDesk = (projectId: Id, taskId: Id | null, occasion: string): useFileDesk.Result => {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { toastError } = useErrorToast();
  const { run, busy } = useAction();
  const [service] = React.useState(() => new ProjectsService());
  const desk = deskOf(projectId, taskId);
  const state = React.useSyncExternalStore(desk.subscribe, desk.read);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<ErrorCode | null>(null);
  /** Only the latest answer counts. */
  const latest = React.useRef(0);
  const saving = React.useRef<Promise<unknown>>(Promise.resolve());
  const of = taskId ?? undefined;

  const readTree = React.useCallback(async () => {
    const request = ++latest.current;
    const asked = desk.askTree();
    setLoading(true);
    const [tree, problem] = await service.files(projectId, of).then(
      found => [found, null] as const,
      (reason: unknown) => [null, codeOf(reason)] as const,
    );
    if (tree) desk.takeTree(asked, tree);
    if (latest.current !== request) return;
    setError(problem);
    setLoading(false);
  }, [service, desk, projectId, of]);

  const readFile = React.useCallback(
    async (path: string) => {
      const before = desk.file(path);
      if (!before) return;
      const [file, problem] = await service.readFile(projectId, { taskId: of, tree: desk.read().tree?.sha, path }).then(
        found => [plain(found), null] as const,
        (reason: unknown) => [null, codeOf(reason)] as const,
      );
      const now = desk.file(path);
      // Saved or read meanwhile, so this answer is about an older one.
      if (!now || now.file !== before.file) return;
      if (!file) return desk.changeFile(path, now.file && problem !== 'not_found' ? {} : { error: problem });
      if (!now.isDirty) return desk.changeFile(path, { file, error: null, version: now.file?.text === file.text ? now.version : now.version + 1, ask: now.ask?.kind === 'changed' ? null : now.ask });
      const isSame = file.hash === now.file?.hash;
      desk.changeFile(path, { error: null, ask: !isSame && file.hash ? { kind: 'changed', hash: file.hash } : now.ask });
    },
    [service, desk, projectId, of],
  );

  const refetch = React.useCallback(async () => {
    await readTree();
    const { shown } = desk.read();
    if (shown !== null) await readFile(shown);
  }, [desk, readTree, readFile]);

  React.useEffect(() => {
    void readTree();
    return () => {
      latest.current++;
    };
  }, [readTree, occasion]);

  // An agent or another program may have written it while something else was in front.
  const { shown } = state;
  React.useEffect(() => {
    if (shown !== null) void readFile(shown);
  }, [shown, readFile, occasion]);
  React.useEffect(() => {
    const onFocus = () => void refetch();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refetch]);

  const save = async (path: string, over?: string): Promise<boolean> => {
    const open = desk.file(path);
    const hash = over ?? open?.file?.hash;
    if (!open || !hash || (!open.isDirty && over === undefined)) return false;
    const text = desk.text(path);
    const work = run(async () => {
      try {
        return await service.saveFile(projectId, { taskId: of, path, text, hash });
      } catch (reason) {
        const other = reason instanceof OrcError && reason.code === 'stale' ? savedFileSchema.safeParse(reason.details) : null;
        if (!other?.success) throw reason;
        desk.changeFile(path, { ask: { kind: 'changed', hash: other.data.hash } });
        return null;
      }
    }, SAVE_MESSAGES);
    saving.current = work;
    const done = await work;
    if (!done?.value) return false;
    desk.saved(path, text, done.value.hash);
    void readTree();
    return true;
  };

  /** Resolves with what was in the way, or null. */
  const place = async (ask: () => Promise<ChangedTree>, take: (changed: ChangedTree) => void): Promise<ErrorCode | null> => {
    // One that arrives under the old name would be lost.
    await saving.current;
    try {
      take(await ask());
      return null;
    } catch (reason) {
      return codeOf(reason);
    }
  };

  return {
    state,
    desk,
    loading,
    error,
    isSaving: busy,
    refetch: () => void refetch(),
    save: path => void save(path),
    overwrite: (path, hash) => void save(path, hash),
    reload: path => {
      // From here on what was typed doesn't count. The editor can still undo the exchange.
      desk.changeFile(path, { isDirty: false, ask: null, file: null });
      void readFile(path);
    },
    close: path => {
      if (!desk.file(path)?.isDirty) return desk.drop(path);
      desk.show(path);
      desk.changeFile(path, { ask: { kind: 'close' } });
    },
    saveAndClose: async path => {
      if (await save(path)) desk.drop(path);
    },
    make: path =>
      place(
        () => service.makeFile(projectId, { taskId: of, path }),
        made => {
          desk.takeTree(desk.askTree(), made.tree);
          desk.show(made.path, null, true);
        },
      ),
    rename: async (path, name) => {
      const next = `${path.slice(0, path.lastIndexOf('/') + 1)}${name}`;
      // Open since there was another file of that name.
      const old = desk.read().files.filter(file => !isAt(path)(file.path) && isAt(next)(file.path));
      if (old.some(({ isDirty }) => isDirty)) return 'conflict';
      return place(
        () => service.renameFile(projectId, { taskId: of, path, name }),
        changed => {
          for (const file of old) desk.drop(file.path);
          desk.renamed(path, changed.path, changed.tree);
        },
      );
    },
    define: async name => {
      try {
        const places = await service.symbol(projectId, name);
        if (places.length === 0) addToast({ kind: 'info', message: t('files.no_definition', { name }) });
        else if (places.length === 1) desk.show(places[0]!.path, places[0]!.line);
        else desk.change({ places: { name, places } });
      } catch (reason) {
        toastError(reason);
      }
    },
  };
};

export namespace useFileDesk {
  export interface Result {
    state: DeskState;
    /** To fold, to show and to keep. All that asks the daemon is beside it. */
    desk: FileDesk;
    /** The tree is being read. */
    loading: boolean;
    error: ErrorCode | null;
    isSaving: boolean;
    refetch: () => void;
    /** Only over the file that the owner has seen. Otherwise the file asks what to do. */
    save: (path: string) => void;
    /** Over what somebody else wrote, which is the one with this hash. */
    overwrite: (path: string, hash: string) => void;
    /** Takes the file as it is now in place of what was typed. */
    reload: (path: string) => void;
    /** Asks first when something isn't saved. */
    close: (path: string) => void;
    saveAndClose: (path: string) => Promise<void>;
    /** An empty file, which is opened then. Resolves with what was in the way, or null. */
    make: (path: string) => Promise<ErrorCode | null>;
    /** A file or folder, where it is. What is open of it stays as it is. Resolves like `make`. */
    rename: (path: string, name: string) => Promise<ErrorCode | null>;
    /** Goes to where the index knows this name from. */
    define: (name: string) => Promise<void>;
  }
}
