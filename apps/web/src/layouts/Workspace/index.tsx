import type { Id } from '@orc/contracts';
import classnames from 'classnames';
import { AppMenu } from 'components/AppMenu';
import { BrandMark } from 'components/BrandMark';
import { PageHeader } from 'components/PageHeader';
import { SidePanel } from 'components/SidePanel';
import { TaskPanel } from 'components/TaskPanel';
import { UpdateButton } from 'components/UpdateButton';
import { Dialog } from 'components/ui/Dialog';
import { IconButton } from 'components/ui/IconButton';
import { useMediaQuery } from 'hooks/useMediaQuery';
import { useRailCollapsed } from 'hooks/useRailCollapsed';
import { SidebarContext } from 'hooks/useSidebar';
import { SidePanelContext, type Place, type PlaceId, type SidePanelState } from 'hooks/useSidePanel';
import { useStoredFlag } from 'hooks/useStoredFlag';
import { useStoredText } from 'hooks/useStoredText';
import { useTaskAddress } from 'hooks/useTaskAddress';
import { Activity, Ellipsis, FolderOpen, PanelLeft, PanelRight } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, useLocation, useNavigate } from 'react-router';
import { desktopMenu } from 'utils/desktop';
import { wantsComposer } from 'utils/paths';
import { isMacLike } from 'utils/shortcuts';
import { WidthHandle } from './components/WidthHandle';
import cssClasses from './Workspace.scss';

// Keep the first in sync with $breakpoint-compact in styles/variables.scss.
const COMPACT_QUERY = '(min-width: 960px)';
const WIDE_QUERY = '(min-width: 1280px)';
const CONTENT_ID = 'content';
/** Named when the button still hid the whole side bar. Who had it hidden now gets the small one. */
const SIDEBAR_KEY = 'minion.sidebar-hidden';
const PLACE_KEY = 'minion.side-panel';

/** With the projects and the last entry, all that fits the bottom bar of a phone. */
const BAR_ITEMS = 3;

type Overlay = 'sidebar' | 'status' | 'panel' | null;

const NO_PLACES: readonly Place[] = [];

/**
 * The app frame. From 960px: one title row across the window, below it the side bar, in full or as
 * a strip of icons, and beside that the page. The side panel, with a task or one of `places`, is a
 * column beside the page from 1280px and opens over it below that. Below 960px there is one column
 * and a bottom bar, and the side bar opens as a drawer.
 *
 * What is at the sides is mounted only while it is on screen, so it must take its data from
 * providers above the layout rather than hold it.
 */
export function Workspace({
  title,
  subtitle,
  place,
  description,
  actions,
  tools,
  progress,
  isStream = false,
  hasOwnHeading = false,
  isTitleShown = false,
  isFullWidth = false,
  sidebar,
  places = NO_PLACES,
  taskId: ownTaskId = null,
  navItems = [],
  banner,
  children,
}: Workspace.Props) {
  const { t } = useTranslation();
  const hasSidebar = useMediaQuery(COMPACT_QUERY);
  const isWide = useMediaQuery(WIDE_QUERY);
  const { collapsed, toggle } = useRailCollapsed(isStream);
  const navigate = useNavigate();
  const { taskId: openedId, closed } = useTaskAddress();
  const taskId = openedId ?? ownTaskId;
  const [keptPlace, setKeptPlace] = useStoredText(PLACE_KEY);
  /** Null: the task, or without one what was chosen last. */
  const [chosen, setChosen] = React.useState<PlaceId | null>(null);
  const [seenTaskId, setSeenTaskId] = React.useState(taskId);
  const [isSidebarSmall, setSidebarSmall] = useStoredFlag(SIDEBAR_KEY, false);
  const [overlay, setOverlay] = React.useState<Overlay>(null);
  const { pathname, key, state } = useLocation();
  const [seenPath, setSeenPath] = React.useState(pathname);
  const [seenKey, setSeenKey] = React.useState(key);
  const panelToggleRef = React.useRef<HTMLButtonElement>(null);
  const columnRef = React.useRef<HTMLElement>(null);
  const openerRef = React.useRef<Element | null>(null);
  const tabsRef = React.useRef<HTMLElement>(null);

  // Where even the tightened tabs don't all fit, the one you are on must not be a hidden one.
  React.useEffect(() => {
    const showActive = () => {
      const tabs = tabsRef.current;
      const tab = tabs?.querySelector(`.${cssClasses.active}`);
      if (!tabs || !tab) return;
      const outer = tabs.getBoundingClientRect();
      const inner = tab.getBoundingClientRect();
      // Not scrollIntoView, which would also scroll the boxes around the bar.
      tabs.scrollLeft += Math.max(0, inner.right - outer.right) - Math.max(0, outer.left - inner.left);
    };
    showActive();
    window.addEventListener('resize', showActive);
    return () => window.removeEventListener('resize', showActive);
  }, [pathname, hasSidebar]);

  // Adjusted during render, so the new page never shows underneath an open drawer.
  if (seenPath !== pathname) {
    setSeenPath(pathname);
    setOverlay(null);
  }
  // A new chat can have the address of the one before, and its message box must not be behind the drawer.
  if (seenKey !== key) {
    setSeenKey(key);
    if (wantsComposer(state)) setOverlay(null);
  }
  // Who opens a task wants to see it, whatever was beside the page before.
  if (seenTaskId !== taskId) {
    setSeenTaskId(taskId);
    setChosen(null);
  }

  // Beside the page nothing traps the focus as a dialog does, so it is moved there and back.
  React.useEffect(() => {
    if (!isWide) return;
    if (openedId !== null) {
      openerRef.current = document.activeElement;
      columnRef.current?.focus({ preventScroll: true });
    } else if (openerRef.current instanceof HTMLElement && openerRef.current.isConnected) {
      openerRef.current.focus({ preventScroll: true });
      openerRef.current = null;
    }
  }, [isWide, openedId]);

  const isPanelOpen = openedId !== null || (isWide ? !collapsed : overlay === 'panel');
  const placeId = [chosen, taskId === null ? keptPlace : null].find(id => places.some(place => place.id === id)) ?? (taskId === null ? places[0]?.id : null) ?? null;
  const shown = isPanelOpen ? ((placeId as PlaceId | null) ?? 'task') : null;
  const sidePanel = React.useMemo(
    (): SidePanelState => ({
      places,
      shown,
      hasTask: taskId !== null,
      isColumn: isWide,
      open: what => {
        setChosen(what === 'task' ? null : what);
        if (what !== 'task') setKeptPlace(what);
        if (isPanelOpen) return;
        // What was pressed can go away while the panel is open, which would drop the focus to the
        // start of the page. A sheet also gives the focus back to this button when it closes.
        panelToggleRef.current?.focus();
        if (!isWide) setOverlay('panel');
        else if (collapsed) toggle();
      },
    }),
    [places, shown, taskId, isWide, setKeptPlace, isPanelOpen, collapsed, toggle],
  );
  const closeTask = () => void navigate(closed, { replace: true });
  const closePanel = () => {
    if (openedId !== null) return closeTask();
    if (!isWide) return setOverlay(null);
    panelToggleRef.current?.focus();
    if (!collapsed) toggle();
  };
  const togglePanel = () => {
    if (!isPanelOpen) {
      if (isWide) toggle();
      else setOverlay('panel');
      return;
    }
    if (openedId !== null) closeTask();
    if (isWide && !collapsed) toggle();
  };
  const sidebarSize = React.useMemo(() => ({ isSmall: isSidebarSmall, open: () => setSidebarSmall(false) }), [isSidebarSmall, setSidebarSmall]);
  const closeOverlay = () => setOverlay(null);
  // A link to the page you are already on changes no path, but should still close.
  const closeOnLink = (event: React.MouseEvent) => {
    if ((event.target as Element).closest('a')) closeOverlay();
  };

  const isUnder = (path: string) => pathname === path || pathname.startsWith(`${path}/`);
  const link = (item: Workspace.NavItem) => (
    <React.Fragment key={item.to}>
      {item.separated && <span className={cssClasses.divider} aria-hidden />}
      <NavLink
        to={item.to}
        end={item.end}
        className={({ isActive }) => classnames(cssClasses.link, (isActive || item.also?.some(isUnder)) && cssClasses.active)}
      >
        <span className={cssClasses['link-icon']} aria-hidden>
          {item.icon}
        </span>
        <span>{item.label}</span>
        {item.badge && <span className={cssClasses.count}>{item.badge}</span>}
      </NavLink>
    </React.Fragment>
  );
  const hidden = hasSidebar ? [] : navItems.slice(BAR_ITEMS);
  const isOnHidden = hidden.some(item => isUnder(item.to));
  // Canvas and ledger pages say what they are above their content. A phone's top bar does that for all.
  const hasPageHeader = hasSidebar && !isStream && !hasOwnHeading;

  // A Mac's window buttons begin the row. Its apps have this button right after them, and then the name.
  const isAfterWindowButtons = desktopMenu() !== null && isMacLike();
  const sidebarToggle = (
    <IconButton
      label={t(isSidebarSmall ? 'workspace.open_sidebar' : 'workspace.shrink_sidebar')}
      icon={<PanelLeft size={16} strokeWidth={1.75} />}
      onClick={() => setSidebarSmall(!isSidebarSmall)}
    />
  );

  const heading = (
    // Beside the tabs a chat with the Manager needs no title, but a screen reader still gets one.
    <div className={classnames(cssClasses.heading, hasSidebar && (isTitleShown ? cssClasses.named : cssClasses.unseen))}>
      <h1 className={cssClasses.title} title={title}>
        {title}
      </h1>
      {subtitle && <div className={cssClasses.subtitle}>{subtitle}</div>}
    </div>
  );

  return (
    <SidePanelContext.Provider value={sidePanel}>
      <div className={classnames(cssClasses.shell, desktopMenu() && cssClasses.desktop)}>
        <a className={cssClasses.skip} href={`#${CONTENT_ID}`}>
          {t('workspace.skip_to_content')}
        </a>
        <header className={cssClasses.header}>
          {hasSidebar && (
            <div className={cssClasses.lead}>
              {isAfterWindowButtons && sidebarToggle}
              <div className={cssClasses.name}>
                <AppMenu>
                  <BrandMark size="sm" />
                  <span>{t('common.app_name')}</span>
                </AppMenu>
              </div>
              {!isAfterWindowButtons && sidebarToggle}
            </div>
          )}
          <div className={cssClasses.bar}>
            {hasSidebar ? (
              <>
                {/* A page of no project is named here, one of a project by its tabs. */}
                <span className={cssClasses.place} title={place ?? title}>
                  {place ?? title}
                </span>
                {/* A single section needs no tab to choose it. */}
                {navItems.length > 1 && (
                  <nav ref={tabsRef} className={cssClasses.tabs} aria-label={t('workspace.sections')}>
                    {navItems.map(link)}
                  </nav>
                )}
                {(isStream || hasOwnHeading) && heading}
              </>
            ) : (
              <>
                {/* Without a side bar the mark alone leads to the desktop app's menu, and only there. */}
                {desktopMenu() && (
                  <AppMenu>
                    <BrandMark size="sm" />
                  </AppMenu>
                )}
                {heading}
              </>
            )}
            <div className={cssClasses.end}>
              {/* The side bar has a card for it at its foot. */}
              {!hasSidebar && <UpdateButton />}
              {hasSidebar && progress && <div className={cssClasses.progress}>{progress}</div>}
              {!hasSidebar && actions}
              {tools}
              {hasSidebar && (
                <IconButton
                  ref={panelToggleRef}
                  label={t('workspace.toggle_panel')}
                  icon={<PanelRight size={16} strokeWidth={1.75} />}
                  aria-expanded={isPanelOpen}
                  onClick={togglePanel}
                />
              )}
            </div>
          </div>
        </header>
        <div className={cssClasses.columns}>
          {hasSidebar && (
            <aside className={classnames(cssClasses.sidebar, isSidebarSmall && cssClasses.small)} aria-label={t('workspace.sidebar')}>
              <div className={cssClasses.side}>
                <SidebarContext.Provider value={sidebarSize}>
                  {sidebar}
                </SidebarContext.Provider>
              </div>
            </aside>
          )}
          <div className={cssClasses.center}>
            {banner}
            <div className={cssClasses.body}>
              <main id={CONTENT_ID} className={classnames(cssClasses.main, !isStream && !isFullWidth && cssClasses.steady)} tabIndex={-1}>
                {hasPageHeader && (
                  <div className={classnames(cssClasses['page-header'], isFullWidth && cssClasses['full-width'])}>
                    <PageHeader title={title} description={description} actions={actions} />
                  </div>
                )}
                {children}
              </main>
              {isWide && isPanelOpen && (
                <aside
                  ref={columnRef}
                  className={cssClasses.column}
                  aria-label={t('workspace.panel')}
                  tabIndex={-1}
                  onKeyDown={event => {
                    // A menu or dialog inside closes by itself.
                    if (event.key === 'Escape' && !event.defaultPrevented && openedId !== null && !(event.target as Element).closest('dialog, [role="menu"]')) closeTask();
                  }}
                >
                  <WidthHandle isSidebarSmall={isSidebarSmall} />
                  {taskId === null ? <SidePanel open title={t('workspace.panel')} onClose={closePanel} /> : <TaskPanel taskId={taskId} isOpen onClose={closePanel} />}
                </aside>
              )}
            </div>
            {!hasSidebar && (
              <nav className={cssClasses.bottom} aria-label={t('workspace.sections')}>
                <button type="button" className={cssClasses.link} onClick={() => setOverlay('sidebar')}>
                  <FolderOpen size={20} strokeWidth={1.75} aria-hidden />
                  <span>{t('workspace.projects')}</span>
                </button>
                {navItems.slice(0, BAR_ITEMS).map(link)}
                <button type="button" className={classnames(cssClasses.link, isOnHidden && cssClasses.active)} onClick={() => setOverlay('status')}>
                  {hidden.length > 0 ? <Ellipsis size={20} strokeWidth={1.75} aria-hidden /> : <Activity size={20} strokeWidth={1.75} aria-hidden />}
                  <span>{t(hidden.length > 0 ? 'workspace.more' : 'workspace.status')}</span>
                </button>
              </nav>
            )}
          </div>
        </div>
        <Dialog open={!hasSidebar && overlay === 'sidebar'} title={t('common.app_name')} placement="left" onClose={closeOverlay}>
          <div className={cssClasses.drawer} onClick={closeOnLink}>
            {sidebar}
          </div>
        </Dialog>
        <Dialog open={!hasSidebar && overlay === 'status'} title={t(hidden.length > 0 ? 'workspace.more' : 'workspace.workstation')} placement="right" onClose={closeOverlay}>
          <div className={cssClasses.drawer} onClick={closeOnLink}>
            {hidden.length > 0 && (
              <>
                <nav className={cssClasses.more} aria-label={t('workspace.sections')}>
                  {/* A list has no room for the line between the two kinds of section. */}
                  {hidden.map(item => link({ ...item, separated: false }))}
                </nav>
                <h3 className={cssClasses['status-title']}>{t('workspace.workstation')}</h3>
              </>
            )}
            {places.find(({ id }) => id === 'workstation')?.content}
          </div>
        </Dialog>
        {!isWide && (
          <>
            <TaskPanel taskId={taskId} isOpen={taskId !== null && isPanelOpen} onClose={closePanel} />
            <SidePanel open={taskId === null && isPanelOpen} title={t('workspace.panel')} onClose={closePanel} />
          </>
        )}
      </div>
    </SidePanelContext.Provider>
  );
}

export namespace Workspace {
  /** A section of the current project: a tab on wide screens, a bottom bar entry on phones. */
  export interface NavItem {
    to: string;
    label: string;
    /** About 20px. Shown in the bottom bar only. */
    icon: React.ReactNode;
    badge?: string;
    /** Active only on exactly `to`, not on paths below it. */
    end?: boolean;
    /** Other paths this section is about, with all below them. */
    also?: readonly string[];
    /** Begins another kind of section, with a line before it. */
    separated?: boolean;
  }
  export interface Props {
    /** The page's h1. */
    title: string;
    /** Below the title on a phone. Beside the tabs only a screen reader gets it. */
    subtitle?: React.ReactNode;
    /** What the title row names before the tabs. Default: the title. */
    place?: string;
    /** The line under the title of a canvas or ledger page. */
    description?: React.ReactNode;
    /** What can be done with the whole page: beside its title, on a phone in the top bar. Keep it short. */
    actions?: React.ReactNode;
    /** Stays in the top bar at every width, before the button of the side panel. */
    tools?: React.ReactNode;
    /** How far the project's tasks are. Left out on a phone. */
    progress?: React.ReactNode;
    /** A conversation: it has no title of its own on the page, and the side panel is open beside it. */
    isStream?: boolean;
    /** The page draws its heading itself, as one that stands in the middle. The title is for screen readers then. */
    hasOwnHeading?: boolean;
    /** The tabs don't say which conversation this is, so the top bar shows its title. */
    isTitleShown?: boolean;
    /** The page takes all the width, so its header does too: an action ends where the content does. */
    isFullWidth?: boolean;
    /** The left column. It reads its size from `useSidebar`. */
    sidebar?: React.ReactNode;
    /** What the side panel can show besides a task. The first one is shown until the owner chooses another. Keep the same array while nothing changes. */
    places?: readonly Place[];
    /** The task that the page itself is about. One in the address comes first. */
    taskId?: Id | null;
    /** The most used first: a phone shows three in its bottom bar and the others under "More". */
    navItems?: readonly NavItem[];
    /** Full-width strip under the top bar, for things that need the owner. */
    banner?: React.ReactNode;
    /** The page. It sits in a flex column that scrolls. */
    children?: React.ReactNode;
  }
}
