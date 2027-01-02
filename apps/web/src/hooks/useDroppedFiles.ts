import * as React from 'react';

/** A dialog has forms of its own, and what is dropped beside one isn't meant for what lies behind it. */
const isInDialog = (target: EventTarget | null): boolean => target instanceof Element && target.closest('dialog') !== null;

/**
 * Takes files that are dropped anywhere on the page, but for places that take them themselves. Returns
 * whether some are being dragged over it now.
 */
export function useDroppedFiles(onFiles: (files: File[]) => void): boolean {
  const [isOver, setIsOver] = React.useState(false);
  const take = React.useRef(onFiles);

  React.useEffect(() => {
    take.current = onFiles;
  }, [onFiles]);

  React.useEffect(() => {
    // On the document: after the places inside the page, and before `useFileDropGuard` refuses what nobody took.
    const isMine = (event: DragEvent): boolean => !event.defaultPrevented && event.dataTransfer?.types.includes('Files') === true && !isInDialog(event.target);
    const over = (event: DragEvent) => {
      const mine = isMine(event);
      if (mine) event.preventDefault();
      setIsOver(mine);
    };
    const drop = (event: DragEvent) => {
      setIsOver(false);
      if (!isMine(event)) return;
      event.preventDefault();
      take.current([...event.dataTransfer!.files]);
    };
    const leave = (event: DragEvent) => {
      // Without a next element it has left the window, and not only gone to another part of the page.
      if (!event.relatedTarget) setIsOver(false);
    };
    document.addEventListener('dragover', over);
    document.addEventListener('drop', drop);
    document.addEventListener('dragleave', leave);
    return () => {
      document.removeEventListener('dragover', over);
      document.removeEventListener('drop', drop);
      document.removeEventListener('dragleave', leave);
    };
  }, []);

  return isOver;
}
