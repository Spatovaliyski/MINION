import type { CommandRule, Id } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import * as React from 'react';
import { ProjectSettingsService } from '../services/ProjectSettings';
import { useRead } from './useProjectFiles';

/**
 * The commands the project always allows. No event tells of a change, so they are read when the
 * page opens and after `remove`, also a failed one: the rule may be gone already.
 */
export const useCommandRules: (projectId: Id) => {
  rules: CommandRule[] | null;
  loading: boolean;
  error: boolean;
  removing: boolean;
  refetch: () => void;
  remove: (ruleId: Id) => Promise<void>;
} = projectId => {
  const [service] = React.useState(() => new ProjectSettingsService());
  const { value: rules, loading, error, refetch } = useRead(() => service.commandRules(projectId));
  const { busy: removing, run } = useAction();

  const remove = async (ruleId: Id) => {
    await run(() => service.deleteCommandRule(ruleId));
    refetch();
  };

  return { rules, loading, error, removing, refetch, remove };
};
