import { useNotes, useOverview } from 'hooks/useLive';
import { useMachines } from 'hooks/useMachines';
import { useNow } from 'hooks/useNow';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { NoticesService } from 'services/Notices';
import { NoticeMemory } from 'utils/noticeMemory';
import { NoticeQueue } from 'utils/noticeQueue';
import { noticesOf, wordNotices, type Notice, type NoticeKind } from 'utils/notices';
import { paths } from 'utils/paths';

/** A window can stay in front long after its owner has left. After this long without input they count as away. */
export const AWAY_MS = 3 * 60_000;
/** Nothing arrives while a project stands still, so that is looked for by the clock. */
const TICK_MS = 60_000;
/** What tells that somebody is at the page. */
const INPUTS = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const;
/**
 * Not in the "Needs you" bar. Only the accounts page is sure to show them: the column with the accounts
 * can be closed, and a narrow window has none.
 */
const OF_ACCOUNTS: ReadonlySet<NoticeKind> = new Set(['account', 'blocked', 'quota']);

const isOn = (pathname: string, page: string): boolean => `${pathname}/`.startsWith(`${page}/`);

/** The "Needs you" bar is on every page; the end of a goal only shows in its project. */
const isInSight = ({ kind, projectId }: Notice, pathname: string): boolean => {
  if (kind === 'goal') return isOn(pathname, paths.lead(projectId!));
  return !OF_ACCOUNTS.has(kind) || isOn(pathname, paths.accounts);
};

const isLookedAt = (notice: Notice, pathname: string, inputAt: number): boolean =>
  document.visibilityState === 'visible' && document.hasFocus() && Date.now() - inputAt < AWAY_MS && isInSight(notice, pathname);

/** When the owner last did something in this page, or came to its window, in epoch ms. */
function useInputAt(): React.RefObject<number> {
  const inputAt = React.useRef(0);
  React.useEffect(() => {
    const note = () => {
      inputAt.current = Date.now();
    };
    // Whoever has just opened the page is there.
    note();
    INPUTS.forEach(type => window.addEventListener(type, note, { capture: true, passive: true }));
    // Not captured: that would count every element that takes the cursor by itself.
    window.addEventListener('focus', note);
    return () => {
      INPUTS.forEach(type => window.removeEventListener(type, note, { capture: true }));
      window.removeEventListener('focus', note);
    };
  }, []);
  return inputAt;
}

/** Tells the owner through the system what newly needs them, and of each goal that is done. */
export function useNotices() {
  const overview = useOverview();
  const { notes, error } = useNotes(null);
  const { handovers } = useMachines();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [service] = React.useState(() => new NoticesService());
  const inputAt = useInputAt();
  const now = useNow(TICK_MS);
  // The queue lives as long as the page, and reads what is current when it decides.
  const latest = React.useRef({ overview, pathname, navigate, t });
  React.useEffect(() => {
    latest.current = { overview, pathname, navigate, t };
  });
  const [queue] = React.useState(
    () =>
      new NoticeQueue(new NoticeMemory(), {
        isSeen: notice => isLookedAt(notice, latest.current.pathname, inputAt.current),
        tell: notices => {
          const { overview, t, navigate } = latest.current;
          if (!overview || !service.isOn()) return;
          void service.show(wordNotices(notices, overview, t), to => void latest.current.navigate(to));
        },
      }),
  );

  React.useEffect(() => service.onOpen(to => void latest.current.navigate(to)), [service]);

  // Without the notes their proposals would look new each time they arrive.
  const isComplete = overview !== null && (notes !== null || error !== null);
  React.useEffect(() => {
    if (isComplete) queue.update(noticesOf(overview, notes ?? [], Date.now(), handovers));
  }, [queue, isComplete, overview, notes, handovers, now]);

  React.useEffect(() => () => queue.stop(), [queue]);
}
