import { APP_NAME, LINK_ENABLED } from '@orc/contracts';
import { Page } from 'components/Page';
import { SectionLayout } from 'components/SectionLayout';
import { useMediaQuery } from 'hooks/useMediaQuery';
import { AppFrame } from 'layouts/AppFrame';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet, useLocation } from 'react-router';
import { paths } from 'utils/paths';
import { SettingsHeaderSlot, SettingsSlot } from './components/SettingsActions';

// Keep in sync with $breakpoint-compact: below it a page has no header for buttons.
const WIDE_QUERY = '(min-width: 960px)';

/** `name` is the entry in the list, `title` and `description` head the page. */
const GENERAL = { to: paths.settings, name: 'settings.general', title: 'settings.general', description: 'settings.general_description' };
const SECTIONS = [
  GENERAL,
  { to: paths.agents, name: 'agents.title', title: 'agents.title', description: 'agents.intro' },
  { to: paths.accounts, name: 'accounts.title', title: 'accounts.title', description: 'accounts.intro' },
  { to: paths.notes(null), name: 'memory.shared.title', title: 'memory.shared.title', description: 'memory.shared.description' },
  { to: paths.phoneSettings, name: 'settings.phone', title: 'phone.title', description: 'phone.intro' },
  { to: paths.homeNetworkSettings, name: 'settings.home_network', title: 'homeNetwork.title', description: 'homeNetwork.intro' },
  ...(LINK_ENABLED ? [{ to: paths.linkedSettings, name: 'linked.title', title: 'linked.title', description: 'linked.intro' }] : []),
  { to: paths.computerSettings, name: 'settings.computer_title', title: 'settings.computer_title', description: 'settings.computer_description' },
];

/** The frame of the settings: one address per section, so each can be linked to. */
export function Settings() {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const isWide = useMediaQuery(WIDE_QUERY);
  const [slot, setSlot] = React.useState<HTMLDivElement | null>(null);
  const current = SECTIONS.find(section => section.to === pathname) ?? GENERAL;

  return (
    <AppFrame
      title={t(current.title)}
      subtitle={t('settings.title')}
      place={t('settings.title')}
      description={t(current.description, { app: APP_NAME })}
      actions={isWide && <SettingsHeaderSlot slotRef={setSlot} />}
    >
      <Page>
        <SectionLayout
          label={t('settings.sections')}
          items={SECTIONS.map(section => ({ to: section.to, label: t(section.name), isCurrent: section === current }))}
        >
          <SettingsSlot.Provider value={slot}>
            <Outlet />
          </SettingsSlot.Provider>
        </SectionLayout>
      </Page>
    </AppFrame>
  );
}
