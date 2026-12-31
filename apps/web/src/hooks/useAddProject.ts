import { addProjectProblemSchema, OrcError, slowScanSchema, type AddProjectProblem as Refusal, type Id } from '@orc/contracts';
import { useErrorToast } from 'hooks/useErrorToast';
import * as React from 'react';
import { ProjectsService } from 'services/Projects';

export interface AddProjectProblem {
  /** duplicate: it was added before. too_slow: reading it takes too long. folder: something else about it that the owner can correct. */
  reason: Refusal['reason'] | 'duplicate' | 'too_slow' | 'folder';
  repositories: string[];
}

const CORRECTABLE = new Set<string>(['invalid', 'not_found', 'rule_broken']);

const problemIn = (error: unknown): AddProjectProblem | null => {
  if (!(error instanceof OrcError)) return null;
  if (error.code === 'conflict') return { reason: 'duplicate', repositories: [] };
  if (slowScanSchema.safeParse(error.details).success) return { reason: 'too_slow', repositories: [] };
  const refusal = addProjectProblemSchema.safeParse(error.details);
  if (refusal.success) return refusal.data;
  return CORRECTABLE.has(error.code) ? { reason: 'folder', repositories: [] } : null;
};

/** Adds a repository. What the owner can correct ends up in `problem`; the rest is a toast. */
export const useAddProject: () => {
  adding: boolean;
  problem: AddProjectProblem | null;
  /** Resolves with the new project's id, or null when it failed. */
  add: (project: ProjectsService.NewProject) => Promise<Id | null>;
  /** For what another question about the same folder was refused with. True when it ends up in `problem`. */
  refuse: (error: unknown) => boolean;
  /** For when the owner changes what was wrong. */
  dismiss: () => void;
} = () => {
  const { toastError } = useErrorToast();
  const [service] = React.useState(() => new ProjectsService());
  const [adding, setAdding] = React.useState(false);
  const [problem, setProblem] = React.useState<AddProjectProblem | null>(null);

  const refuse = React.useCallback(
    (error: unknown) => {
      const known = problemIn(error);
      if (known) setProblem(known);
      else toastError(error);
      return known !== null;
    },
    [toastError],
  );

  const add = async (project: ProjectsService.NewProject) => {
    setAdding(true);
    setProblem(null);
    try {
      return (await service.add(project)).id;
    } catch (error) {
      // The folder was read before, so a refusal that doesn't name it as the reason is about something else.
      if (problemIn(error)?.reason === 'folder') toastError(error);
      else refuse(error);
      return null;
    } finally {
      setAdding(false);
    }
  };

  return { adding, problem, add, refuse, dismiss: () => setProblem(null) };
};
