import type { Id, TerminalView } from '@orc/contracts';
import { useErrorToast } from 'hooks/useErrorToast';
import * as React from 'react';
import { TerminalsService } from 'services/Terminals';

/** Until the screen is there and has measured itself. */
const FIRST_SIZE = { columns: 80, rows: 24 };
const MESSAGES = { conflict: 'terminal.too_many', not_found: 'terminal.no_folder', rule_broken: 'terminal.no_folder', unavailable: 'terminal.no_shell' };

/**
 * The terminals of a project, also those in the folders of its tasks. Nothing tells the page when another window opens
 * or closes one, so the list is read again with `refetch`.
 */
export const useTerminals: (projectId: Id) => {
  terminals: TerminalView[];
  loading: boolean;
  error: boolean;
  /** One is being opened or closed. */
  isBusy: boolean;
  refetch: () => Promise<void>;
  /** In the folder of the task, or of the project. Null when it failed, after saying so. */
  open: (taskId: Id | null) => Promise<TerminalView | null>;
  close: (id: Id) => Promise<void>;
  /** The program in it has ended. It stays in the list until it is closed. */
  markEnded: (id: Id, exitCode: number) => void;
} = projectId => {
  const [service] = React.useState(() => new TerminalsService());
  const [found, setFound] = React.useState<{ of: Id; terminals: TerminalView[] }>({ of: projectId, terminals: [] });
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState(false);
  const [isBusy, setBusy] = React.useState(false);
  const { toastError } = useErrorToast();
  // Which project the page shows now: an answer about another one is late.
  const current = React.useRef<Id | null>(null);

  const change = (update: (terminals: TerminalView[]) => TerminalView[]) => setFound(now => (now.of === projectId ? { ...now, terminals: update(now.terminals) } : now));

  const refetch = React.useCallback(async () => {
    try {
      const terminals = await service.list(projectId);
      if (current.current !== projectId) return;
      setFound({ of: projectId, terminals });
      setError(false);
    } catch {
      if (current.current === projectId) setError(true);
    } finally {
      if (current.current === projectId) setLoading(false);
    }
  }, [service, projectId]);

  React.useEffect(() => {
    current.current = projectId;
    setLoading(true);
    void refetch();
    return () => {
      current.current = null;
    };
  }, [projectId, refetch]);

  const run = async <T>(action: () => Promise<T>): Promise<T | null> => {
    setBusy(true);
    try {
      return await action();
    } catch (failure) {
      toastError(failure, MESSAGES);
      // The list may be what was wrong.
      void refetch();
      return null;
    } finally {
      setBusy(false);
    }
  };

  return {
    terminals: found.of === projectId ? found.terminals : [],
    loading,
    error,
    isBusy,
    refetch,
    open: taskId =>
      run(async () => {
        const opened = await service.open(projectId, { ...FIRST_SIZE, ...(taskId !== null && { taskId }) });
        change(terminals => [...terminals, opened]);
        return opened;
      }),
    close: async id => {
      await run(async () => {
        await service.close(id);
        change(terminals => terminals.filter(terminal => terminal.id !== id));
      });
    },
    markEnded: (id, exitCode) => change(terminals => terminals.map(terminal => (terminal.id === id ? { ...terminal, exitCode } : terminal))),
  };
};
