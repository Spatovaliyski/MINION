import type { HandoverReview, HandoverView } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { Skeleton } from 'components/ui/Skeleton';
import { useMainComputer } from 'hooks/useMainComputer';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { PROVIDER_NAMES } from 'utils/accounts';
import type { MainDecision } from '../..';
import cssClasses from '../shared.scss';
import { useArrival } from './useArrival';

function Part({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className={cssClasses.part}>
      <h3 className={cssClasses.heading}>{title}</h3>
      {hint && <p className={cssClasses.hint}>{hint}</p>}
      {children}
    </section>
  );
}

// All of it was written on the other computer, so it is shown as plain text and never as markup.
function Review({ review, name }: { review: HandoverReview; name: string }) {
  const { t } = useTranslation();
  const { before, config, rules, roles, missingAccounts, rootPath } = review;
  const commands = config ? [...(config.setup === null ? [] : [`${t('mainComputer.arrived.setup')}: ${config.setup}`]), ...config.gates.map(gate => `${gate.name}: ${gate.run}`)] : [];
  const titleOf = (role: string) => roles.find(row => row.name === role)?.title ?? role;

  return (
    <div className={cssClasses.content}>
      <p>{t('mainComputer.arrived.intro')}</p>
      <dl className={cssClasses.facts}>
        <dt>{t('mainComputer.arrived.folder')}</dt>
        <dd>{rootPath}</dd>
      </dl>
      <Part title={t('mainComputer.arrived.runs')} hint={t('mainComputer.arrived.runs_hint')}>
        {config === null ? (
          <p className={cssClasses.warning}>{t('mainComputer.arrived.broken')}</p>
        ) : commands.length === 0 ? (
          <p>{t('mainComputer.arrived.no_commands')}</p>
        ) : (
          <pre className={cssClasses.code}>{commands.join('\n')}</pre>
        )}
      </Part>
      <Part title={t('mainComputer.arrived.rules')}>{rules.trim() === '' ? <p>{t('mainComputer.arrived.no_rules')}</p> : <pre className={cssClasses.code}>{rules}</pre>}</Part>
      <Part title={t('mainComputer.arrived.roles')}>
        {roles.map(role => (
          <details key={role.name} className={cssClasses.texts}>
            <summary>{role.title}</summary>
            <pre className={cssClasses.code}>{role.instructions.trim() === '' ? t('mainComputer.arrived.no_instructions') : role.instructions}</pre>
          </details>
        ))}
      </Part>
      <Part title={t('mainComputer.arrived.before', { name })} hint={t('mainComputer.arrived.before_hint')}>
        <dl className={cssClasses.facts}>
          <dt>{t('mainComputer.arrived.merge')}</dt>
          <dd>{t(`projectSettings.merge.${before.mergePolicy}`)}</dd>
          <dt>{t('mainComputer.arrived.push')}</dt>
          <dd>{t(`projectSettings.push.${before.pushPolicy}`)}</dd>
          <dt>{t('mainComputer.arrived.approvals')}</dt>
          <dd>{t(`approvals.${before.approvalMode}.name`)}</dd>
          <dt>{t('mainComputer.arrived.files')}</dt>
          <dd>{before.copyFiles.length === 0 ? t('mainComputer.arrived.no_files') : before.copyFiles.join(', ')}</dd>
        </dl>
      </Part>
      {missingAccounts.length > 0 && (
        <Part title={t('mainComputer.arrived.accounts')} hint={t('mainComputer.arrived.accounts_hint')}>
          <ul className={cssClasses.list}>
            {missingAccounts.map(({ role, provider, auth, alias }) => (
              <li key={`${role}:${provider}:${auth}:${alias}`}>{t('mainComputer.arrived.account', { role: titleOf(role), account: `${alias} (${PROVIDER_NAMES[provider]})` })}</li>
            ))}
          </ul>
        </Part>
      )}
      <p className={cssClasses.hint}>{t('mainComputer.arrived.helpers')}</p>
    </div>
  );
}

/** Mounted only while the dialog is open, so nothing is read before the owner asks. */
function Loaded({ handover, name, onReady }: { handover: HandoverView; name: string; onReady: () => void }) {
  const { t } = useTranslation();
  const { review, error, refetch } = useArrival(handover.id);
  const isReady = review !== null;
  React.useEffect(() => {
    if (isReady) onReady();
    // Only when it is there, not when the dialog passes another function.
  }, [isReady]);

  if (review) return <Review review={review} name={name} />;
  if (error) {
    return (
      <div className={cssClasses.content}>
        <p role="alert">{t('mainComputer.arrived.failed')}</p>
        <div>
          <Button size="sm" onClick={refetch}>
            {t('mainComputer.arrived.again')}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div role="status" aria-label={t('mainComputer.arrived.loading')}>
      <Skeleton shape="block" />
    </div>
  );
}

/** What came with an arrived project, all of it to read before anything of it may run here. */
export function ReviewArrival({ handover, open, name, onClose }: MainDecision.DialogProps & { handover: HandoverView }) {
  const { t } = useTranslation();
  const { busy, confirmArrival } = useMainComputer();
  /** Nobody can agree to what is not on screen. */
  const [isReady, setIsReady] = React.useState(false);
  const close = () => {
    setIsReady(false);
    onClose();
  };

  return (
    <Dialog
      open={open}
      placement="large"
      title={t('mainComputer.arrived.dialog', { project: handover.projectName })}
      onClose={close}
      actions={
        <>
          <Button onClick={close}>{t('mainComputer.cancel')}</Button>
          <Button
            kind="decision"
            loading={busy}
            disabled={!isReady}
            onClick={async () => {
              if (await confirmArrival(handover.id)) close();
            }}
          >
            {t('mainComputer.arrived.submit')}
          </Button>
        </>
      }
    >
      <Loaded handover={handover} name={name} onReady={() => setIsReady(true)} />
    </Dialog>
  );
}
