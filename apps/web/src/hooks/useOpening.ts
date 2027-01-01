import type { Id, OpenEntry, OpeningView } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import { useEnvironment } from 'hooks/useEnvironment';
import * as React from 'react';
import { ProjectsService } from 'services/Projects';

/** Its usual texts are about agents and changes, not about what the owner opens. */
const MESSAGES = { rule_broken: 'open.failed.gone', unavailable: 'open.failed.program' };

/**
 * What of a project, or of one of its tasks, can be opened in the programs of the PC. Read only when `refresh` asks,
 * because it starts Git and most menus stay closed. `opening` is null until then, and also when it couldn't be read:
 * opening something then says what is wrong.
 */
export const useOpening: (
  projectId: Id,
  taskId?: Id,
) => {
  /** Only on the PC itself. The daemon refuses it from elsewhere. */
  isPossible: boolean;
  opening: OpeningView | null;
  loading: boolean;
  refresh: () => void;
  open: (entry: OpenEntry) => Promise<void>;
} = (projectId, taskId) => {
  const { isLocal } = useEnvironment();
  const { run } = useAction();
  const [service] = React.useState(() => new ProjectsService());
  const [opening, setOpening] = React.useState<OpeningView | null>(null);
  const [loading, setLoading] = React.useState(false);
  /** Only the latest answer counts, and none once this is gone. */
  const latest = React.useRef(0);

  React.useEffect(
    () => () => {
      latest.current = -1;
    },
    [],
  );

  const refresh = async () => {
    if (isLocal !== true) return;
    const request = ++latest.current;
    setLoading(true);
    const next = await service.opening(projectId, taskId).catch(() => null);
    if (latest.current !== request) return;
    setOpening(next);
    setLoading(false);
  };

  return {
    isPossible: isLocal === true,
    opening,
    loading,
    refresh: () => void refresh(),
    open: async entry => void (await run(() => service.open(projectId, entry, taskId), MESSAGES)),
  };
};
