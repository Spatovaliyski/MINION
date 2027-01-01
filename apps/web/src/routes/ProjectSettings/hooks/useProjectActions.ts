import type { Id, ProjectHelper } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import { useToast } from 'hooks/useToast';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { ProjectSettingsService } from '../services/ProjectSettings';

/**
 * Changes one project. The page follows through the event stream. Each call resolves false
 * when it failed, after telling the user; a saved setting is confirmed too.
 */
export const useProjectActions: (projectId: Id) => {
  busy: boolean;
  update: (change: ProjectSettingsService.Change) => Promise<boolean>;
  setCopyFiles: (files: string[]) => Promise<boolean>;
  setHelpers: (helpers: ProjectHelper[], gates: string[] | null) => Promise<boolean>;
} = projectId => {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { busy, run } = useAction();
  const [service] = React.useState(() => new ProjectSettingsService());

  const save = async (change: () => Promise<void>) => {
    const saved = (await run(change)) !== null;
    if (saved) addToast({ kind: 'success', message: t('projectSettings.saved') });
    return saved;
  };

  return {
    busy,
    update: change => save(() => service.update(projectId, change)),
    setCopyFiles: files => save(() => service.setCopyFiles(projectId, files)),
    setHelpers: (helpers, gates) => save(() => service.setHelpers(projectId, helpers, gates)),
  };
};
