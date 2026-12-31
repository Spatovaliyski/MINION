import type { AccountView, ProviderId, SetupView } from '@orc/contracts';
import { Group } from 'components/Group';
import { InstallProgress } from 'components/InstallProgress';
import { ProviderTile } from 'components/ProviderTile';
import { Row } from 'components/Row';
import { StatusMark } from 'components/StatusMark';
import { Button, ButtonLink } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { Skeleton } from 'components/ui/Skeleton';
import type { StatusDot } from 'components/ui/StatusDot';
import { useAction } from 'hooks/useAction';
import { useEnvironment } from 'hooks/useEnvironment';
import { useInstall } from 'hooks/useInstall';
import { useOverview } from 'hooks/useLive';
import { useSetup } from 'hooks/useSetup';
import { ArrowUpRight, Info, RefreshCw } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { MachineService } from 'services/Machine';
import { splitModels } from 'utils/models';
import { paths } from 'utils/paths';
import { formatBytes } from 'utils/quantity';
import { SettingsActions } from '../SettingsActions';
import shared from '../shared.scss';
import cssClasses from './Agents.scss';

const AGENTS: readonly ProviderId[] = ['claude', 'codex'];

type Program = SetupView['programs'][number];

const TONES: Record<Program['status'], StatusDot.Tone> = { ok: 'ok', missing: 'off', too_old: 'warn', broken: 'danger' };

/** One agent: its program, and what the accounts of its provider bring. */
function Agent({ name, program, accounts, installing, isLocal, localNoteId, onChanged }: AgentProps) {
  const { t } = useTranslation();
  const [service] = React.useState(() => new MachineService());
  const { busy, run } = useAction();
  const [isRemoving, setRemoving] = React.useState(false);
  const { status, version, minVersion, source, offer, installUrl } = program;
  const title = t(`setup.program.${name}`);
  const { install, isInstalling, starting } = installing;
  const own = install?.name === name ? install : null;
  // Says why the button is off, for a screen reader too.
  const local = { disabled: isLocal !== true || isInstalling, 'aria-describedby': isLocal === false ? localNoteId : undefined };
  const models = [...new Set(accounts.flatMap(account => splitModels(account.models).latest.map(model => model.name)))];

  const about = (): string => {
    const size = offer?.downloadBytes != null && formatBytes(offer.downloadBytes);
    if (status === 'missing') return size ? t('agents.not_installed', { size }) : t('agents.not_installed_no_offer');
    const now =
      status === 'too_old'
        ? t('setup.program_detail.too_old', { version, minVersion })
        : status === 'broken'
          ? t('setup.program_detail.broken')
          : t(`agents.source.${source ?? 'system'}`, { version });
    return offer && size ? `${now} ${t('agents.newer', { version: offer.version, size })}` : now;
  };

  return (
    <Group
      title={
        <span className={cssClasses.title}>
          <ProviderTile provider={name} />
          {title}
        </span>
      }
    >
      <Row label={t('agents.program')} hint={about()}>
        <StatusMark tone={TONES[status]} label={t(`setup.program_status.${status}`)} />
        {offer && !(own && isInstalling) && (
          <Button size="sm" kind={status === 'ok' ? 'secondary' : 'primary'} loading={starting} {...local} onClick={() => void installing.start(name)}>
            {t(status === 'missing' ? 'agents.install' : 'agents.update')}
          </Button>
        )}
        {source === 'own' && (
          <Button size="sm" kind="ghost" {...local} onClick={() => setRemoving(true)}>
            {t('agents.remove.action')}
          </Button>
        )}
        {status !== 'ok' && (
          <ButtonLink size="sm" kind="ghost" href={installUrl}>
            {t('agents.instructions')}
            <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden />
          </ButtonLink>
        )}
      </Row>
      {own && (
        <div className={cssClasses.install}>
          <InstallProgress install={own} stopping={installing.stopping} onStop={() => void installing.stop()} />
        </div>
      )}
      <Row label={t('agents.accounts')} hint={accounts.length === 0 ? t('agents.no_accounts') : accounts.map(account => account.alias).join(', ')}>
        <Link to={paths.accounts}>{t('agents.open_accounts')}</Link>
      </Row>
      {models.length > 0 && <Row label={t('agents.models')} hint={models.join(', ')} />}
      <Dialog
        open={isRemoving}
        title={t('agents.remove.title', { name: title })}
        onClose={() => setRemoving(false)}
        actions={
          <>
            <Button onClick={() => setRemoving(false)}>{t('agents.cancel')}</Button>
            <Button
              kind="danger"
              loading={busy}
              onClick={async () => {
                if (!(await run(() => service.removeProgram(name)))) return;
                setRemoving(false);
                onChanged();
              }}
            >
              {t('agents.remove.action')}
            </Button>
          </>
        }
      >
        <p>{t('agents.remove.deleted')}</p>
        <p>{t('agents.remove.kept', { name: title })}</p>
      </Dialog>
    </Group>
  );
}

interface AgentProps {
  name: ProviderId;
  program: Program;
  accounts: readonly AccountView[];
  installing: ReturnType<typeof useInstall>;
  /** Null while unknown. */
  isLocal: boolean | null;
  /** The element that says that this works only on the PC. */
  localNoteId: string;
  onChanged: () => void;
}

/** Settings > Agents: the programs the agents run in, and how to get them. */
export function Agents() {
  const { t } = useTranslation();
  const { setup, loading, error, refetch } = useSetup();
  const { isLocal } = useEnvironment();
  const accounts = useOverview()?.accounts ?? [];
  const installing = useInstall(isLocal === true, refetch);
  const localNoteId = React.useId();

  return (
    <>
      <SettingsActions>
        <Button icon={<RefreshCw aria-hidden />} loading={loading} onClick={refetch}>
          {t('setup.check_again')}
        </Button>
      </SettingsActions>
      {!setup && loading && <Skeleton shape="block" />}
      {error && <p className={shared.warning}>{t('setup.check_failed')}</p>}
      {AGENTS.map(name => {
        const program = setup?.programs.find(row => row.name === name);
        return (
          program && (
            <Agent
              key={name}
              {...{ name, program, installing, isLocal, localNoteId }}
              accounts={accounts.filter(account => account.provider === name)}
              onChanged={refetch}
            />
          )
        );
      })}
      {isLocal === false && (
        <p className={cssClasses.note}>
          <Info size={14} strokeWidth={1.75} aria-hidden />
          <span id={localNoteId}>{t('agents.local_only')}</span>
        </p>
      )}
    </>
  );
}
