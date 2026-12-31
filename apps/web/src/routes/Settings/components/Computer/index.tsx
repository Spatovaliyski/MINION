import { Group } from 'components/Group';
import { InstallProgress } from 'components/InstallProgress';
import { ProgramList } from 'components/ProgramList';
import { Row } from 'components/Row';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { Skeleton } from 'components/ui/Skeleton';
import { useEnvironment } from 'hooks/useEnvironment';
import { useInstall } from 'hooks/useInstall';
import { useSetup } from 'hooks/useSetup';
import { useSignOut } from 'hooks/useSignOut';
import { useSystem } from 'hooks/useSystem';
import { RefreshCw } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { paths } from 'utils/paths';
import { SettingsActions } from '../SettingsActions';
import cssClasses from '../shared.scss';
import { Storage } from '../Storage';

/** The PC the daemon runs on, and this device's pairing with it. */
export function Computer() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const system = useSystem();
  const { setup, loading, error, refetch } = useSetup();
  const { isLocal } = useEnvironment();
  const installing = useInstall(isLocal === true, refetch);
  const { signingOut, signOut } = useSignOut();
  const [confirming, setConfirming] = React.useState(false);

  return (
    <>
      <SettingsActions>
        <Button icon={<RefreshCw aria-hidden />} loading={loading} onClick={refetch}>
          {t('setup.check_again')}
        </Button>
      </SettingsActions>
      <Group>
        {system && (
          <>
            <Row className={cssClasses.short} label={t('settings.computer')}>
              <span className={cssClasses.value}>{system.computerName}</span>
            </Row>
            <Row className={cssClasses.short} label={t('settings.version')}>
              <span className={cssClasses.value}>{system.version}</span>
            </Row>
          </>
        )}
        {!setup && loading && <Skeleton shape="row" />}
        {error && <p className={cssClasses.warning}>{t('setup.check_failed')}</p>}
        {setup && (
          <div className={cssClasses.programs}>
            {/* Those of the agents are under Agents. */}
            <ProgramList programs={setup.programs.filter(program => program.name === 'git')} installing={isLocal ? installing : undefined} />
            {installing.install?.name === 'git' && (
              <div className={cssClasses.install}>
                <InstallProgress install={installing.install} stopping={installing.stopping} onStop={() => void installing.stop()} />
              </div>
            )}
          </div>
        )}
      </Group>
      <Storage />
      <Group title={t('settings.device')}>
        <Row label={t('settings.pairing')} hint={t('settings.pairing_hint')}>
          <Button kind="danger" onClick={() => setConfirming(true)}>
            {t('settings.sign_out')}
          </Button>
        </Row>
      </Group>
      <Dialog
        open={confirming}
        title={t('settings.sign_out')}
        onClose={() => setConfirming(false)}
        actions={
          <>
            <Button onClick={() => setConfirming(false)}>{t('settings.cancel')}</Button>
            <Button
              kind="danger"
              loading={signingOut}
              onClick={async () => {
                if (await signOut()) await navigate(paths.pair, { replace: true });
              }}
            >
              {t('settings.sign_out')}
            </Button>
          </>
        }
      >
        <p>{t('settings.sign_out_question')}</p>
      </Dialog>
    </>
  );
}
