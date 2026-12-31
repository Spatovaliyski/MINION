import { Button } from 'components/ui/Button';
import { useAction } from 'hooks/useAction';
import { useEnvironment } from 'hooks/useEnvironment';
import { FolderOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { desktopFolders } from 'utils/desktop';

/**
 * Opens the system's own window for folders, which starts at `start`. Nothing in a browser and on a
 * phone, where a page never learns the path of a folder.
 */
export function ChooseFolder({ start, disabled, onChoose }: ChooseFolder.Props) {
  const { t } = useTranslation();
  const { isLocal } = useEnvironment();
  const { busy, run } = useAction();
  const folders = desktopFolders();
  if (!folders || isLocal !== true) return null;

  return (
    <Button
      size="lg"
      icon={<FolderOpen strokeWidth={1.75} aria-hidden />}
      disabled={disabled || busy}
      onClick={async () => {
        const answer = await run(() => folders.chooseFolder(start || undefined));
        if (answer?.value) onChoose(answer.value);
      }}
    >
      {t('setup.choose_folder')}
    </Button>
  );
}

export namespace ChooseFolder {
  export interface Props {
    /** What is typed so far. */
    start: string;
    disabled?: boolean;
    onChoose: (folder: string) => void;
  }
}
