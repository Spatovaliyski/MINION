import { autonomyOf, autonomySchema, type Autonomy, type ProjectView } from '@orc/contracts';
import classnames from 'classnames';
import { ApprovalMenu } from 'components/ApprovalMenu';
import { FullAccessDialog } from 'components/FullAccessDialog';
import { Menu } from 'components/ui/Menu';
import { useApprovalMode } from 'hooks/useApprovalMode';
import { useEnvironment } from 'hooks/useEnvironment';
import { useConnection } from 'hooks/useLive';
import { ChevronDown, Hand, Rocket, SlidersHorizontal, Workflow, type LucideIcon } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from '../ApprovalMenu/ApprovalMenu.scss';

const ICONS: Record<Autonomy | 'custom', LucideIcon> = { ask: Hand, lead: Workflow, own: Rocket, custom: SlidersHorizontal };

/**
 * How much of the work goes on without the owner: one choice for commands, merging and review, in the message box. The single
 * settings stay in the project's settings. An agent without the team merges nothing, so there it is the approval mode alone.
 */
export function AutonomyMenu({ project }: AutonomyMenu.Props) {
  const { t } = useTranslation();
  const { isLocal } = useEnvironment();
  const { connection } = useConnection();
  const { busy, setAutonomy } = useApprovalMode(project.id);
  const [confirming, setConfirming] = React.useState(false);
  if (project.mode === 'direct') return <ApprovalMenu project={project} isFolding />;

  const level = autonomyOf(project);
  const current = level ?? 'custom';
  const Icon = ICONS[current];
  const name = t(`approvals.autonomy.${current}.name`);

  const choose = async (next: Autonomy) => {
    if (next === level) return;
    if (next === 'own') setConfirming(true);
    else await setAutonomy(next);
  };

  return (
    <>
      <Menu
        label={t('approvals.autonomy.current', { level: name })}
        buttonClassName={classnames(cssClasses.trigger, cssClasses.folding, project.approvalMode === 'full' && cssClasses.open)}
        trigger={
          <>
            <Icon size={14} strokeWidth={1.75} aria-hidden />
            <span className={cssClasses.name}>{name}</span>
            <ChevronDown className={cssClasses.chevron} size={14} strokeWidth={1.75} aria-hidden />
          </>
        }
        note={[
          level === null && t('approvals.autonomy.custom.detail'),
          // There is nothing to rely on then, so the daemon asks the owner about each merge.
          project.config.gates.length === 0 && t('approvals.autonomy.no_gates'),
          t('approvals.autonomy.note'),
          isLocal === false && t('approvals.autonomy.only_pc'),
        ]
          .filter(Boolean)
          .join(' ')}
        items={autonomySchema.options.map(option => {
          const OptionIcon = ICONS[option];
          return {
            id: option,
            label: t(`approvals.autonomy.${option}.name`),
            detail: t(`approvals.autonomy.${option}.detail`),
            icon: <OptionIcon size={16} strokeWidth={1.75} aria-hidden />,
            chosen: option === level,
            danger: option === 'own',
            // Another device may only take rights away.
            disabled: (option !== 'ask' && isLocal !== true) || connection !== 'online' || busy,
            onSelect: () => choose(option),
          };
        })}
      />
      <FullAccessDialog open={confirming} busy={busy} withMerges onClose={() => setConfirming(false)} onConfirm={() => setAutonomy('own')} />
    </>
  );
}

export namespace AutonomyMenu {
  export interface Props {
    project: Pick<ProjectView, 'id' | 'mode' | 'approvalMode' | 'mergePolicy' | 'leadReviews' | 'freshReview' | 'config'>;
  }
}
