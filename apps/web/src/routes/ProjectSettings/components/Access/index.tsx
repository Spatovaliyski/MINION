import type { ProjectView } from '@orc/contracts';
import { ApprovalMenu } from 'components/ApprovalMenu';
import { Group } from 'components/Group';
import { Row } from 'components/Row';
import { useTranslation } from 'react-i18next';
import { CommandRules } from '../CommandRules';
import { CopyFiles } from '../CopyFiles';
import cssClasses from '../shared.scss';

/** What agents may do and see beyond their own folder. Each of the three counts at once or has its own save. */
export function Access({ titleId, project, isLocal, busy, onCopyFiles }: Access.Props) {
  const { t } = useTranslation();

  return (
    <Group titleId={titleId} title={t('projectSettings.access.title')}>
      <div role="group" aria-label={t('approvals.title')}>
        <Row
          label={t('approvals.title')}
          hint={
            <>
              {t(`approvals.${project.approvalMode}.detail`)}
              {isLocal === false && <span className={cssClasses.why}>{t('projectSettings.only_pc')}</span>}
            </>
          }
        >
          <ApprovalMenu project={project} />
        </Row>
      </div>
      <CommandRules project={project} />
      <CopyFiles project={project} isLocal={isLocal} busy={busy} onSave={onCopyFiles} />
    </Group>
  );
}

export namespace Access {
  export interface Props {
    titleId: string;
    project: ProjectView;
    isLocal: boolean | null;
    busy: boolean;
    onCopyFiles: (files: string[]) => Promise<boolean>;
  }
}
