import { agentRoleOf, type AccountView, type Ms, type SystemView } from '@orc/contracts';
import classnames from 'classnames';
import { AccountUsage } from 'components/AccountUsage';
import { ProviderTile } from 'components/ProviderTile';
import { StatusMark } from 'components/StatusMark';
import { Badge } from 'components/ui/Badge';
import { Button } from 'components/ui/Button';
import { Skeleton } from 'components/ui/Skeleton';
import { useConnection, useOverview } from 'hooks/useLive';
import { useMachines } from 'hooks/useMachines';
import { useNow } from 'hooks/useNow';
import { useRefreshAccounts } from 'hooks/useRefreshAccounts';
import { useLiveSystem } from 'hooks/useSystem';
import { Activity, Monitor, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { accountStatus } from 'utils/accounts';
import { paths } from 'utils/paths';
import { formatGigabytes } from 'utils/quantity';
import { formatReset } from 'utils/resetTime';
import { Helpers } from './components/Helpers';
import cssClasses from './WorkstationRail.scss';

const AGE_TICK_MS = 30_000;

function Meter({ label, pct }: { label: string; pct: number }) {
  const { t } = useTranslation();
  const value = Math.round(Math.min(100, Math.max(0, pct)));
  return (
    <div className={cssClasses.meter}>
      <div className={cssClasses.line}>
        <span>{label}</span>
        <span className={cssClasses.value}>{t('rail.percent', { pct: value })}</span>
      </div>
      <progress className={cssClasses.bar} aria-label={label} max={100} value={value} />
    </div>
  );
}

function Machine({ system }: { system: SystemView | null }) {
  const { t } = useTranslation();
  const { connection } = useConnection();
  const { machines } = useMachines();
  const forOthers = machines.reduce((sum, { running }) => sum + running.here, 0);
  if (!system) return <Skeleton shape="block" />;

  const { computerName, cpuPct, ramTotal, ramFree, diskFree, slots, resourceBlock } = system;
  return (
    <div className={classnames(cssClasses.card, cssClasses.machine)}>
      <div className={cssClasses.device}>
        <Monitor size={16} strokeWidth={1.75} aria-hidden />
        <div className={cssClasses.names}>
          <div className={cssClasses.name} title={computerName}>
            {computerName}
          </div>
        </div>
        <StatusMark tone={connection === 'online' ? 'ok' : connection === 'connecting' ? 'busy' : 'danger'} label={t(`connection.${connection}`)} isIconOnly={connection === 'online'} />
      </div>
      <div className={cssClasses.meters}>
        <Meter label={t('rail.cpu')} pct={cpuPct} />
        <Meter label={t('rail.memory')} pct={ramTotal > 0 ? ((ramTotal - ramFree) / ramTotal) * 100 : 0} />
      </div>
      <div className={classnames(cssClasses.note, resourceBlock && cssClasses.alarm)}>
        {t('rail.free', { disk: formatGigabytes(diskFree), memory: formatGigabytes(ramFree) })}
      </div>
      {resourceBlock && (
        <div className={classnames(cssClasses.note, cssClasses.alarm)} role="alert">
          {t('rail.resources_paused', { reason: resourceBlock.text })}
        </div>
      )}
      <div className={cssClasses.slots}>
        <Activity size={14} strokeWidth={1.75} aria-hidden />
        {t('rail.slots', { inUse: slots.worker.inUse, total: slots.worker.total })}
      </div>
      {forOthers > 0 && <div className={cssClasses.note}>{t('linked.rail.for_others', { count: forOthers })}</div>}
    </div>
  );
}

function Account({ account, isManager, now }: { account: AccountView; isManager: boolean; now: Ms }) {
  const { t } = useTranslation();
  const status = accountStatus(account, now);
  const statusText = t(status.key, { time: status.time && formatReset(status.time, now, t) });
  const facts = [
    t(`rail.provider.${account.provider}`),
    account.auth === 'api_key' ? t('rail.api_key') : account.plan,
  ].filter(Boolean);

  return (
    <li className={cssClasses.account}>
      <div className={cssClasses.device}>
        <ProviderTile provider={account.provider} />
        <div className={cssClasses.names}>
          <div className={cssClasses.title}>
            <span className={cssClasses.name}>{account.alias}</span>
            {isManager && <Badge>{t('rail.manager')}</Badge>}
          </div>
          <div className={classnames(cssClasses.note, cssClasses.facts)}>{facts.join(' · ')}</div>
        </div>
        <StatusMark tone={status.tone} label={statusText} isIconOnly />
      </div>
      {/* The icon is enough while all is well; anything else is said in words. */}
      {status.tone !== 'ok' && <div className={cssClasses.state}>{statusText}</div>}
      <AccountUsage account={account} now={now} />
    </li>
  );
}

/** The right column: how the PC is doing, and what each account has left. */
export function WorkstationRail() {
  const { t } = useTranslation();
  const overview = useOverview();
  const system = useLiveSystem();
  const now = useNow(AGE_TICK_MS);
  const { refreshing, refresh } = useRefreshAccounts();
  const accounts = overview?.accounts ?? [];
  const managerAccounts = new Set(overview?.sessions.filter(session => agentRoleOf(session) === 'lead').map(session => session.accountId));

  return (
    <div className={cssClasses.rail}>
      <Machine system={system} />
      <Helpers />
      <div className={cssClasses.line}>
        <h2 className={cssClasses.heading}>{t('rail.accounts')}</h2>
        {accounts.length > 0 && (
          <Button
            kind="ghost"
            size="sm"
            loading={refreshing}
            icon={<RefreshCw size={14} strokeWidth={1.75} aria-hidden />}
            onClick={() => void refresh(accounts.map(account => account.id))}
          >
            {t('rail.refresh')}
          </Button>
        )}
      </div>
      {accounts.length === 0 ? (
        <p className={cssClasses.note}>{t('rail.no_accounts')}</p>
      ) : (
        <ul className={classnames(cssClasses.card, cssClasses.accounts)}>
          {accounts.map(account => (
            <Account key={account.id} account={account} isManager={managerAccounts.has(account.id)} now={now} />
          ))}
        </ul>
      )}
      <Link to={paths.accounts} className={cssClasses.manage}>
        {t('rail.manage')}
      </Link>
    </div>
  );
}
