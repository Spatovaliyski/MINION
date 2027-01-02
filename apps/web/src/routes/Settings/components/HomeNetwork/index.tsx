import { APP_NAME, type HomeNetwork as State, type SystemView } from '@orc/contracts';
import { CopyButton } from 'components/CopyButton';
import { Group } from 'components/Group';
import { Row } from 'components/Row';
import { StatusMark } from 'components/StatusMark';
import { Button } from 'components/ui/Button';
import { Skeleton } from 'components/ui/Skeleton';
import { useEnvironment } from 'hooks/useEnvironment';
import { useSystem } from 'hooks/useSystem';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { formatDate } from 'utils/dateFormat';
import { Devices } from '../Phone/components/Devices';
import { useDevices } from '../Phone/useDevices';
import shared from '../shared.scss';
import { AddPc } from './components/AddPc';
import cssClasses from './HomeNetwork.scss';
import { useHomeNetwork } from './useHomeNetwork';

/** Long enough to go round to every other PC. */
const EXPIRES_SOON_MS = 30 * 24 * 3600 * 1000;

/** Narrow on purpose: this port, only from the same network, and only where the network is marked as private. */
const firewallCommand = (port: number): string =>
  `New-NetFirewallRule -DisplayName "${APP_NAME} home network" -Direction Inbound -Protocol TCP -LocalPort ${port} -RemoteAddress LocalSubnet -Profile Private -Action Allow`;

function Addresses({ home }: { home: State }) {
  const { t } = useTranslation();
  return (
    <div className={shared.block}>
      <StatusMark tone="ok" label={t('homeNetwork.on')} />
      <p>
        {t('homeNetwork.open_at')} {home.addresses[0]?.includes('.local:') && t('homeNetwork.open_at_name')}
      </p>
      <ul className={cssClasses.addresses}>
        {home.addresses.map(address => (
          <li key={address}>
            <code>{address}</code>
            <CopyButton text={address} label={t('homeNetwork.copy', { address })} />
          </li>
        ))}
      </ul>
      {home.uncovered.length > 0 && <p className={cssClasses.warning}>{t('homeNetwork.uncovered', { addresses: home.uncovered.join(', ') })}</p>}
    </div>
  );
}

/** `system`: of the computer that runs MINION, which the browser may not be on. Without it nothing is said that is only true on one. */
function Trouble({ port, system }: { port: number; system: SystemView['system'] | undefined }) {
  const { t } = useTranslation();
  const command = firewallCommand(port);
  const isWindows = system === 'windows';
  return (
    <Group title={t(isWindows ? 'homeNetwork.trouble.title_windows' : 'homeNetwork.trouble.title')}>
      <ul className={cssClasses.list}>
        {isWindows && (
          <>
            <li>{t('homeNetwork.trouble.network')}</li>
            <li>
              {t('homeNetwork.trouble.firewall', { app: APP_NAME })}
              <div className={cssClasses.command}>
                <code>{command}</code>
                <CopyButton text={command} label={t('homeNetwork.trouble.copy')} />
              </div>
            </li>
            <li>{t('homeNetwork.trouble.ask', { app: APP_NAME })}</li>
          </>
        )}
        {system === 'macos' && <li>{t('homeNetwork.trouble.mac')}</li>}
        <li>{t('homeNetwork.trouble.awake')}</li>
        <li>{t('homeNetwork.trouble.away')}</li>
        <li>{t('homeNetwork.trouble.servers', { app: APP_NAME })}</li>
      </ul>
    </Group>
  );
}

/** Settings > Home network: the address for other PCs, how to add one, and what to do when it can't be reached. */
export function HomeNetwork() {
  const { t } = useTranslation();
  const { isLocal } = useEnvironment();
  const system = useSystem()?.system;
  const { home, error, busy, reload, turnOn, turnOff, renew } = useHomeNetwork();
  const devices = useDevices();
  const [isRenewing, setIsRenewing] = React.useState(false);

  if (isLocal === null) return <Skeleton shape="block" />;
  const isOn = home?.state === 'on';
  const certificate = home?.certificate ?? null;
  const canRenew = isOn || home?.state === 'needs_certificate';

  return (
    <>
      <Group>
        {!home && !error && <Skeleton shape="row" />}
        {error && (
          <Row label={<span role="alert">{t('homeNetwork.load_failed')}</span>}>
            <Button size="sm" onClick={() => void reload()}>
              {t('homeNetwork.again')}
            </Button>
          </Row>
        )}
        {home && (
          <Row
            label={t('homeNetwork.access')}
            hint={
              <>
                {/* Both regions are always there, so that a screen reader notices what changes in them. */}
                <span role="status">
                  {home.state === 'off' && t('homeNetwork.off_hint')}
                  {home.state === 'opening' && t('homeNetwork.opening')}
                </span>
                {isLocal && home.state !== 'off' && home.state !== 'opening' && t('homeNetwork.turn_off_hint')}
              </>
            }
          >
            {isLocal && (
              <>
                {(home.state === 'off' || home.state === 'failed') && (
                  <Button kind="primary" size="sm" loading={busy} onClick={() => void turnOn()}>
                    {t(home.state === 'off' ? 'homeNetwork.turn_on' : 'homeNetwork.again')}
                  </Button>
                )}
                {home.state !== 'off' && (
                  <Button size="sm" disabled={busy} onClick={() => void turnOff()}>
                    {t('homeNetwork.turn_off')}
                  </Button>
                )}
              </>
            )}
          </Row>
        )}
        {/* What needs more than the row's hint: something wrong, or the addresses. */}
        <div className={cssClasses.state} role="status">
          {home?.state === 'needs_certificate' && <p className={shared.warning}>{t('homeNetwork.needs_certificate')}</p>}
          {home?.state === 'no_network' && <p className={shared.warning}>{t('homeNetwork.no_network')}</p>}
          {home?.state === 'failed' && (
            <p className={shared.warning}>
              {t('homeNetwork.failed')} {home.note}
            </p>
          )}
          {isOn && <Addresses home={home} />}
        </div>
        {!isLocal && <p className={shared.text}>{t('homeNetwork.only_pc', { app: APP_NAME })}</p>}
        {isLocal && canRenew && !isRenewing && (
          <Row
            label={t('homeNetwork.certificate')}
            hint={
              certificate && (
                <span className={certificate.expiresAt - Date.now() < EXPIRES_SOON_MS ? cssClasses.warning : undefined}>
                  {t('homeNetwork.expires', { date: formatDate(certificate.expiresAt) })}
                </span>
              )
            }
          >
            <Button size="sm" onClick={() => setIsRenewing(true)}>
              {t('homeNetwork.renew')}
            </Button>
          </Row>
        )}
        {isLocal && canRenew && isRenewing && (
          <Row label={t('homeNetwork.renew_question')}>
            <Button size="sm" onClick={() => setIsRenewing(false)}>
              {t('homeNetwork.renew_keep')}
            </Button>
            <Button
              size="sm"
              kind="danger"
              loading={busy}
              onClick={async () => {
                if (await renew()) setIsRenewing(false);
              }}
            >
              {t('homeNetwork.renew')}
            </Button>
          </Row>
        )}
      </Group>
      {isLocal && isOn && certificate && <AddPc certificate={certificate} refetchDevices={devices.refetch} />}
      {/* Also while it is off: the system asks at the moment it is turned on. */}
      {isLocal && home && <Trouble port={home.port} system={system} />}
      <Devices devices={devices} isLocal={isLocal} />
    </>
  );
}
