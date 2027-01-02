import type { AgentAddress, Id } from '@orc/contracts';
import { useSidePanel } from 'hooks/useSidePanel';
import { useParams } from 'react-router';
import { desktopBridge } from 'utils/desktop';

/**
 * Shows the preview of the owner's app: beside the page for the project on it, and otherwise in a window of its own. Null
 * outside the desktop app, which is the only one that can.
 */
export const useOpenPreview = (): ((projectId: Id, to: AgentAddress) => void) | null => {
  const panel = useSidePanel();
  const { projectId: here } = useParams();
  const bridge = desktopBridge();
  if (!bridge) return null;
  return (projectId, to) => {
    if (panel && projectId === here && panel.places.some(({ id }) => id === 'browser')) panel.open('browser');
    else void bridge.openPreview(projectId, to);
  };
};
