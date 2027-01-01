import { approvalModeSchema, type ApprovalMode, type ProjectView } from '@orc/contracts';
import classnames from 'classnames';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { Menu } from 'components/ui/Menu';
import { useApprovalMode } from 'hooks/useApprovalMode';
import { useEnvironment } from 'hooks/useEnvironment';
import { useConnection } from 'hooks/useLive';
import { ChevronDown, Hand, ShieldAlert, ShieldCheck, type LucideIcon } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from './ApprovalMenu.scss';

const ICONS: Record<ApprovalMode, LucideIcon> = { ask: Hand, auto: ShieldCheck, full: ShieldAlert };

/**
 * Who decides when an agent wants to do something beyond its normal tools and folder: the owner, the agent's
 * own safety check, or nobody, apart from commands that MINION stops. Counts for the whole project. Only full access asks once more.
 */
export function ApprovalMenu({ project, isFolding = false }: ApprovalMenu.Props) {
  const { t } = useTranslation();
  const { isLocal } = useEnvironment();
  const { connection } = useConnection();
  const { busy, setApprovalMode } = useApprovalMode(project.id);
  const [confirming, setConfirming] = React.useState(false);
  const { approvalMode: current } = project;
  const Icon = ICONS[current];

  const choose = async (mode: ApprovalMode) => {
    if (mode === current) return;
    if (mode === 'full') setConfirming(true);
    else await setApprovalMode(mode);
  };

  return (
    <>
      <Menu
        label={t('approvals.current', { mode: t(`approvals.${current}.name`) })}
        buttonClassName={classnames(cssClasses.trigger, isFolding && cssClasses.folding, current === 'full' && cssClasses.open)}
        trigger={
          <>
            <Icon size={14} strokeWidth={1.75} aria-hidden />
            <span className={cssClasses.name}>{t(`approvals.${current}.name`)}</span>
            <ChevronDown className={cssClasses.chevron} size={14} strokeWidth={1.75} aria-hidden />
          </>
        }
        note={t(isLocal === false ? 'approvals.only_pc' : 'approvals.note')}
        items={approvalModeSchema.options.map(mode => {
          const ModeIcon = ICONS[mode];
          return {
            id: mode,
            label: t(`approvals.${mode}.name`),
            detail: t(`approvals.${mode}.detail`),
            icon: <ModeIcon size={16} strokeWidth={1.75} aria-hidden />,
            chosen: mode === current,
            danger: mode === 'full',
            disabled: isLocal !== true || connection !== 'online' || busy,
            onSelect: () => choose(mode),
          };
        })}
      />
      <Dialog
        open={confirming}
        title={t('approvals.confirm.title')}
        onClose={() => setConfirming(false)}
        actions={
          <>
            <Button onClick={() => setConfirming(false)}>{t('approvals.confirm.cancel')}</Button>
            <Button
              kind="danger"
              loading={busy}
              onClick={async () => {
                if (await setApprovalMode('full')) setConfirming(false);
              }}
            >
              {t('approvals.confirm.action')}
            </Button>
          </>
        }
      >
        <p>{t('approvals.confirm.warning')}</p>
        <p>{t('approvals.confirm.check')}</p>
        <p>{t('approvals.confirm.manager')}</p>
        <p>{t('approvals.confirm.limits')}</p>
      </Dialog>
    </>
  );
}

export namespace ApprovalMenu {
  export interface Props {
    project: Pick<ProjectView, 'id' | 'approvalMode'>;
    /** Only its icon on a narrow page, where it shares a line with other controls. */
    isFolding?: boolean;
  }
}
