import * as React from 'react';

/**
 * A file dropped beside a place that takes it would be opened in place of the app, and what is
 * unsent would be gone. This refuses it everywhere that nothing else has taken it.
 */
export function useFileDropGuard() {
  React.useEffect(() => {
    // On the window, which hears it after everything on the page.
    const refuse = (event: DragEvent) => {
      if (event.defaultPrevented || !event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'none';
    };
    window.addEventListener('dragover', refuse);
    window.addEventListener('drop', refuse);
    return () => {
      window.removeEventListener('dragover', refuse);
      window.removeEventListener('drop', refuse);
    };
  }, []);
}
