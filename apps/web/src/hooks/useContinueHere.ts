import { OrcError, type Id, type Sha } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import { useToast } from 'hooks/useToast';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { LinkService } from 'services/Link';

/**
 * Goes on here with the work of a helper that is gone. `stale`: there is a newer commit than `headSha`, and nothing
 * was started. Every outcome was told to the user.
 */
export const useContinueHere: () => {
  busy: boolean;
  continueHere: (taskId: Id, headSha: Sha) => Promise<'done' | 'stale' | 'failed'>;
} = () => {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { busy, run } = useAction();
  const [service] = React.useState(() => new LinkService());

  const continueHere = async (taskId: Id, headSha: Sha) => {
    const attempt = async () => {
      try {
        await service.continueHere(taskId, headSha);
        return 'done' as const;
      } catch (error) {
        if (error instanceof OrcError && error.code === 'stale') return 'stale' as const;
        throw error;
      }
    };
    const result = await run(attempt, { conflict: 'linked.task.left.over' });
    if (result === null) return 'failed';
    addToast(result.value === 'done' ? { kind: 'success', message: t('linked.task.left.done') } : { kind: 'error', message: t('linked.task.left.stale') });
    return result.value;
  };

  return { busy, continueHere };
};
