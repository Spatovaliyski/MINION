import { Menu } from 'components/ui/Menu';
import { useDesktopMenu } from 'hooks/useDesktopMenu';
import { ChevronDown, Download, Globe, Monitor, MonitorSmartphone, Power, RotateCw, Scan, Square, SquareCheck, ZoomIn, ZoomOut } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from './AppMenu.scss';

const ICON = { size: 16, strokeWidth: 1.75, 'aria-hidden': true } as const;

/**
 * Turns the app's mark or name into the menu of the desktop app, which has no menu bar. In a
 * browser and on a phone it is only what it wraps, or nothing in the corner.
 */
export function AppMenu({ children, isInCorner }: AppMenu.Props) {
  const { t } = useTranslation();
  const { isThere, state, refresh, act } = useDesktopMenu();

  // Known before the first opening, so the list doesn't grow as it appears.
  React.useEffect(() => void refresh(), [refresh]);

  if (!isThere) return isInCorner ? null : <>{children}</>;

  const items: Menu.Item[] = [{ id: 'connect', label: t('appMenu.connect'), icon: <MonitorSmartphone {...ICON} />, onSelect: () => act('connect') }];
  if (state?.isRemote) {
    items.push({ id: 'here', label: t('appMenu.use_this_computer'), icon: <Monitor {...ICON} />, onSelect: () => act('useThisComputer') });
  }
  if (state && !state.isRemote) {
    items.push({ id: 'browser', label: t('appMenu.open_in_browser'), icon: <Globe {...ICON} />, onSelect: () => act('openInBrowser') });
  }
  if (state && state.startsAtSignIn !== null) {
    const Box = state.startsAtSignIn ? SquareCheck : Square;
    items.push({ id: 'sign-in', label: t('appMenu.at_sign_in'), icon: <Box {...ICON} />, checked: state.startsAtSignIn, onSelect: () => act('startAtSignIn') });
  }
  // Once there is one, UpdateCard says so in the side bar, or UpdateButton in a narrow window.
  if (state?.update?.step === 'none') {
    items.push({ id: 'update', label: t('appMenu.check_for_update'), icon: <Download {...ICON} />, onSelect: () => act('checkForUpdate') });
  }
  items.push(
    { id: 'reload', label: t('appMenu.reload'), icon: <RotateCw {...ICON} />, separated: true, onSelect: () => act('reload') },
    { id: 'zoom-in', label: t('appMenu.zoom_in'), icon: <ZoomIn {...ICON} />, onSelect: () => act('zoomIn') },
    { id: 'zoom-out', label: t('appMenu.zoom_out'), icon: <ZoomOut {...ICON} />, onSelect: () => act('zoomOut') },
    { id: 'zoom-reset', label: t('appMenu.zoom_reset'), icon: <Scan {...ICON} />, onSelect: () => act('zoomReset') },
    // Another computer's agents go on when this window closes.
    { id: 'quit', label: t(state && !state.isRemote ? 'appMenu.quit_local' : 'appMenu.quit'), icon: <Power {...ICON} />, separated: true, onSelect: () => act('quit') },
  );

  const menu = (
    <Menu
      label={t('appMenu.label')}
      items={items}
      align="start"
      buttonClassName={cssClasses.trigger}
      onOpen={() => void refresh()}
      trigger={
        <>
          {children}
          <ChevronDown size={14} strokeWidth={1.75} aria-hidden className={cssClasses.chevron} />
        </>
      }
    />
  );
  return isInCorner ? <div className={cssClasses.corner}>{menu}</div> : menu;
}

export namespace AppMenu {
  export interface Props {
    /** The mark, with or without the name beside it. */
    children: React.ReactNode;
    /** For a page without a header or side bar: the way back must be on every page. */
    isInCorner?: boolean;
  }
}
