import type { Id } from '@orc/contracts';
import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import { Page } from 'components/Page';
import { Skeleton } from 'components/ui/Skeleton';
import { useProject } from 'hooks/useLive';
import { AppFrame } from 'layouts/AppFrame';
import { CircleX } from 'lucide-react';
import type * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import type { ProjectData } from 'utils/liveViews';
import cssClasses from './ProjectPage.scss';

function Loaded({ projectId, title, description, actions, className, children }: ProjectPage.Props & { projectId: Id }) {
  const { t } = useTranslation();
  const { project: data, error } = useProject(projectId);

  const line = typeof description === 'function' ? data && description(data) : description;

  return (
    // What can be done with the page needs what is being loaded.
    <AppFrame title={title} description={line} actions={data && actions} projectId={projectId}>
      {data ? (
        <Page className={className}>{children(data)}</Page>
      ) : error ? (
        <EmptyPlaceholder icon={CircleX} isProblem message={t(error === 'not_found' ? 'team.page.not_found' : 'team.page.failed')} />
      ) : (
        <Page className={cssClasses.loading} role="status" aria-label={t('common.loading')}>
          <Skeleton shape="block" />
          <Skeleton shape="block" />
        </Page>
      )}
    </AppFrame>
  );
}

/** A page about the project in the address: its frame, loading and error states. */
export function ProjectPage(props: ProjectPage.Props) {
  const { projectId = '' } = useParams<{ projectId: string }>();
  // Another project starts with fresh drafts and dialogs.
  return <Loaded key={projectId} projectId={projectId} {...props} />;
}

export namespace ProjectPage {
  export interface Props {
    title: string;
    /** The line under the title. One made from the project shows once that is there. */
    description?: string | ((data: ProjectData) => string);
    /** What can be done with the whole page, once the project is there. */
    actions?: React.ReactNode;
    /** For the page below the header. */
    className?: string;
    children: (data: ProjectData) => React.ReactNode;
  }
}
