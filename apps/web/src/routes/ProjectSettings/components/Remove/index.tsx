import type { ProjectView } from '@orc/contracts';
import { Group } from 'components/Group';
import { RemoveProject } from 'components/RemoveProject';
import { Row } from 'components/Row';
import { Button } from 'components/ui/Button';
import * as React from 'react';
import { useTranslation } from 'react-i18next';

export function Remove({ titleId, project }: Remove.Props) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = React.useState(false);

  return (
    <Group titleId={titleId} title={t('projectSettings.remove.title')}>
      <div>
        <Row label={t('projectSettings.remove.row', { name: project.name })} hint={t(project.main?.state === 'elsewhere' ? 'projectSettings.remove.hint_copy' : 'projectSettings.remove.hint', { folder: project.rootPath })}>
          <Button kind="danger" onClick={() => setConfirming(true)}>
            {t('projectSettings.remove.action')}
          </Button>
        </Row>
        <RemoveProject project={project} open={confirming} onClose={() => setConfirming(false)} />
      </div>
    </Group>
  );
}

export namespace Remove {
  export interface Props {
    titleId: string;
    project: ProjectView;
  }
}
