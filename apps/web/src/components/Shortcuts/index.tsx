import { Dialog } from 'components/ui/Dialog';
import { useNotes, useOverview } from 'hooks/useLive';
import { ShortcutsContext, type FilesKey, type ShortcutsApi } from 'hooks/useShortcuts';
import { useMachines } from 'hooks/useMachines';
import { useSystem } from 'hooks/useSystem';
import { useToast } from 'hooks/useToast';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { attentionList } from 'utils/attention';
import { paths } from 'utils/paths';
import { isMacLike, isTyping, nextNeed, placeOf, shortcutOf, type Jump } from 'utils/shortcuts';
import { CommandSearch } from './components/CommandSearch';
import cssClasses from './Shortcuts.scss';

type Open = 'search' | 'help' | null;

function Help() {
  const { t } = useTranslation();
  const command = t(isMacLike() ? 'shortcuts.command_key_mac' : 'shortcuts.command_key');
  const rows = [
    { keys: [command, 'K'], text: 'shortcuts.search' },
    { keys: [command, 'P'], text: 'shortcuts.file' },
    { keys: [command, 'Shift', 'F'], text: 'shortcuts.find' },
    { keys: ['N'], text: 'shortcuts.next' },
    { keys: [command, t('needs.enter_key')], text: 'shortcuts.answer' },
    { keys: ['?'], text: 'shortcuts.help' },
    { keys: ['Esc'], text: 'shortcuts.close' },
  ];
  return (
    <>
      <dl className={cssClasses.list}>
        {rows.map(({ keys, text }) => (
          <React.Fragment key={text}>
            <dt>
              {keys.map(key => (
                <kbd key={key} className={cssClasses.key}>
                  {key}
                </kbd>
              ))}
            </dt>
            <dd>{t(text)}</dd>
          </React.Fragment>
        ))}
      </dl>
      <p className={cssClasses.note}>{t('shortcuts.note')}</p>
    </>
  );
}

/** The keys that work on every page, the command search and the list of the keys. */
export function Shortcuts({ children }: Shortcuts.Props) {
  const { t } = useTranslation();
  const overview = useOverview();
  const system = useSystem();
  const { notes } = useNotes(null);
  const { handovers } = useMachines();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { addToast } = useToast();
  const [open, setOpen] = React.useState<Open>(null);
  const last = React.useRef<Jump | null>(null);
  const files = React.useRef<((key: FilesKey) => void) | null>(null);
  // The same list as the "Needs you" strip.
  const needs = overview ? attentionList(overview, system?.resourceBlock ?? null, notes ?? [], handovers) : [];

  const goToNext = () => {
    setOpen(null);
    last.current = nextNeed(needs, last.current);
    if (!last.current) return addToast({ kind: 'info', message: t('needs.empty') });
    void navigate(placeOf(needs[last.current.index]!));
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const shortcut = shortcutOf(event);
    if (shortcut === null) return;
    if (shortcut === 'file' || shortcut === 'find') {
      // Also on a page without files: nobody wants to print one.
      event.preventDefault();
      if (!event.repeat) files.current?.(shortcut);
      return;
    }
    // Any dialog of the app: it may hold unsaved text, or a decision.
    const isInDialog = document.querySelector('dialog[open]') !== null;
    if (shortcut === 'search') {
      // Also from a field, and again to close. Elsewhere the browser keeps its own.
      if (isInDialog && open !== 'search') return;
      event.preventDefault();
      // A held key must not open and close it over and over.
      if (event.repeat) return;
      return setOpen(open === 'search' ? null : 'search');
    }
    // Its path also leads into an editor, which hides its inside from the page.
    if (isInDialog || isTyping(event.composedPath()[0] ?? null)) return;
    // One letter must not throw away a setup that is half done.
    if (shortcut === 'next' && pathname === paths.newProject) return;
    event.preventDefault();
    if (shortcut === 'help') setOpen('help');
    else goToNext();
  };

  // Kept in a ref so that the listener is added once and still reads what is current.
  const latest = React.useRef(onKeyDown);
  React.useEffect(() => {
    latest.current = onKeyDown;
  });
  React.useEffect(() => {
    const listener = (event: KeyboardEvent) => latest.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const [api] = React.useState<ShortcutsApi>(() => ({
    showHelp: () => setOpen('help'),
    takeFileKeys: take => {
      files.current = take;
    },
  }));
  const close = () => setOpen(null);

  return (
    <ShortcutsContext.Provider value={api}>
      {children}
      <Dialog open={open === 'search'} title={t('commands.title')} onClose={close}>
        <CommandSearch onNext={needs.length > 0 ? goToNext : null} onHelp={() => setOpen('help')} onClose={close} />
      </Dialog>
      <Dialog open={open === 'help'} title={t('shortcuts.title')} onClose={close}>
        <Help />
      </Dialog>
    </ShortcutsContext.Provider>
  );
}

export namespace Shortcuts {
  export interface Props {
    children?: React.ReactNode;
  }
}
