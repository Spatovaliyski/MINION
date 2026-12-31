import { OrcError, type BrainNodeDetail, type ErrorCode, type Id } from '@orc/contracts';
import * as React from 'react';
import { BrainService } from '../services/Brain';

/**
 * The files and tasks of one feature or skill. `version` is anything that changes when they may
 * have: they are then read again, and the old ones stay until the new ones are there.
 */
export const useBrainNode: (
  projectId: Id,
  nodeId: string,
  version: string,
) => { detail: BrainNodeDetail | null; error: ErrorCode | null } = (projectId, nodeId, version) => {
  const [service] = React.useState(() => new BrainService());
  const [state, setState] = React.useState<{ nodeId: string; detail: BrainNodeDetail | null; error: ErrorCode | null }>({ nodeId, detail: null, error: null });

  React.useEffect(() => {
    let cancelled = false;
    service.node(projectId, nodeId).then(
      detail => {
        if (!cancelled) setState({ nodeId, detail, error: null });
      },
      (error: unknown) => {
        const code = error instanceof OrcError ? error.code : 'internal';
        if (!cancelled) setState(current => ({ nodeId, detail: current.nodeId === nodeId ? current.detail : null, error: code }));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [service, projectId, nodeId, version]);

  return state.nodeId === nodeId ? { detail: state.detail, error: state.error } : { detail: null, error: null };
};
