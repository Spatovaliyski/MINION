import classnames from 'classnames';
import { IconButton } from 'components/ui/IconButton';
import { useExit } from 'hooks/useExit';
import { ToastContext, type Toast, type ToastKind } from 'hooks/useToast';
import { X } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from './Toaster.scss';

// Errors stay longer: they usually ask for something to be done.
const LIFETIME_MS: Record<ToastKind, number> = { success: 5000, info: 5000, error: 8000 };

type Entry = Toast & { id: number };

function Item({ entry, onDismiss }: { entry: Entry; onDismiss: (id: number) => void }) {
  const { t } = useTranslation();
  const ref = React.useRef<HTMLDivElement>(null);
  const [isLeaving, setIsLeaving] = React.useState(false);
  useExit(ref, isLeaving, () => onDismiss(entry.id));

  React.useEffect(() => {
    const timer = setTimeout(() => setIsLeaving(true), LIFETIME_MS[entry.kind]);
    return () => clearTimeout(timer);
  }, [entry]);

  return (
    <div ref={ref} className={classnames(cssClasses.toast, cssClasses[entry.kind], isLeaving && cssClasses.leaving)}>
      <span className={cssClasses.message}>{entry.message}</span>
      <IconButton label={t('common.dismiss')} icon={<X size={16} strokeWidth={1.75} />} onClick={() => setIsLeaving(true)} />
    </div>
  );
}

/** Provides `useToast` and shows what it is given. Mounted once, at the root. */
export function ToastProvider({ children }: ToastProvider.Props) {
  const { t } = useTranslation();
  const [entries, setEntries] = React.useState<Entry[]>([]);
  const nextId = React.useRef(0);
  const region = React.useRef<HTMLDivElement>(null);

  const api = React.useMemo(
    () => ({
      addToast: (toast: Toast) => {
        const id = ++nextId.current;
        // Several reads failing together must not stack the same sentence.
        setEntries(current =>
          current.some(entry => entry.kind === toast.kind && entry.message === toast.message) ? current : [...current, { ...toast, id }],
        );
      },
    }),
    [],
  );

  const dismiss = React.useCallback((id: number) => setEntries(current => current.filter(entry => entry.id !== id)), []);

  // As a popover the region sits in the top layer, above an open dialog. Reopening it
  // puts it back on top of a dialog that opened after it.
  React.useEffect(() => {
    const element = region.current;
    if (!element?.showPopover || entries.length === 0) return;
    if (element.matches(':popover-open')) element.hidePopover();
    element.showPopover();
  }, [entries]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {/* Always present, so screen readers notice what is added to it. */}
      <div ref={region} popover="manual" role="status" aria-label={t('common.notifications')} className={cssClasses.region}>
        {entries.map(entry => (
          <Item key={entry.id} entry={entry} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export namespace ToastProvider {
  export interface Props {
    children?: React.ReactNode;
  }
}
