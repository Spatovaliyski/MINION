import type { AgentAddress, Id } from '@orc/contracts';
import { IconButton } from 'components/ui/IconButton';
import { useOpenPreview } from 'hooks/useOpenPreview';
import { Crosshair } from 'lucide-react';
import { useTranslation } from 'react-i18next';

/**
 * Opens the preview of the owner's app, where a marked spot comes back into this message box. Only
 * the desktop app can do that, so anywhere else there is no button.
 */
export function PreviewButton({ projectId, to }: PreviewButton.Props) {
  const { t } = useTranslation();
  const openPreview = useOpenPreview();
  if (!openPreview) return null;

  return (
    <IconButton
      label={t('composer.mark_spot')}
      icon={<Crosshair size={16} strokeWidth={1.75} aria-hidden />}
      onClick={() => openPreview(projectId, to)}
    />
  );
}

export namespace PreviewButton {
  export interface Props {
    projectId: Id;
    /** The Manager or a role, whose message box gets what is marked. */
    to: AgentAddress;
  }
}
