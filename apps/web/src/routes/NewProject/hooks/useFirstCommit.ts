import { addProjectProblemSchema, OrcError, type AddProjectProblem, type FirstCommitPreview } from '@orc/contracts';
import { useErrorToast } from 'hooks/useErrorToast';
import * as React from 'react';
import { ProjectsService } from 'services/Projects';

export interface FirstCommitProblem {
  /** `unconfirmed`: no answer said what became of it, so the folder may be a repository by now. */
  reason: AddProjectProblem['reason'] | 'unconfirmed';
  detail?: string | undefined;
}

const knownIn = (error: unknown): AddProjectProblem | null => (error instanceof OrcError ? (addProjectProblemSchema.safeParse(error.details).data ?? null) : null);

/** What a first commit of a folder would hold, and making it. Use one for each folder. */
export const useFirstCommit: (folder: string) => {
  preview: FirstCommitPreview | null;
  loading: boolean;
  making: boolean;
  problem: FirstCommitProblem | null;
  /** True when the folder is a repository now. After `changed` the list is the new one. */
  make: (includeLarge: boolean) => Promise<boolean>;
} = folder => {
  const { toastError } = useErrorToast();
  const [service] = React.useState(() => new ProjectsService());
  const [preview, setPreview] = React.useState<FirstCommitPreview | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [making, setMaking] = React.useState(false);
  const [problem, setProblem] = React.useState<FirstCommitProblem | null>(null);

  const look = React.useCallback(async () => {
    setLoading(true);
    try {
      setPreview(await service.previewFirstCommit(folder));
    } catch (error) {
      setPreview(null);
      const known = knownIn(error);
      if (known) setProblem(known);
      else toastError(error);
    }
    setLoading(false);
  }, [folder, service, toastError]);

  React.useEffect(() => {
    void look();
  }, [look]);

  const make = async (includeLarge: boolean) => {
    if (!preview) return false;
    setMaking(true);
    setProblem(null);
    try {
      await service.makeFirstCommit({ rootPath: folder, fingerprint: preview.fingerprint, includeLarge });
      return true;
    } catch (error) {
      const known = knownIn(error);
      setProblem(known ?? { reason: 'unconfirmed' });
      if (known?.reason === 'changed') await look();
      else if (!known) toastError(error);
      return false;
    } finally {
      setMaking(false);
    }
  };

  return { preview, loading, making, problem, make };
};
