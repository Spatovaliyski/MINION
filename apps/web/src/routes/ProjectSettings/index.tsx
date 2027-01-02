import { LINK_ENABLED } from '@orc/contracts';
import { Group } from 'components/Group';
import { ManualRow } from 'components/ManualRow';
import { SectionLayout } from 'components/SectionLayout';
import { useEnvironment } from 'hooks/useEnvironment';
import { useMachines } from 'hooks/useMachines';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import { ProjectPage } from 'routes/Team/components/ProjectPage';
import type { ProjectData } from 'utils/liveViews';
import { isGivenUp } from 'utils/mainNeed';
import { decidesHere } from 'utils/machines';
import { Access } from './components/Access';
import { Checks } from './components/Checks';
import { General } from './components/General';
import { Helpers } from './components/Helpers';
import { MainComputer } from './components/MainComputer';
import { Merging } from './components/Merging';
import { Pushing } from './components/Pushing';
import { Remove } from './components/Remove';
import { SaveBar } from './components/SaveBar';
import { Tokens } from './components/Tokens';
import { useProjectActions } from './hooks/useProjectActions';
import { useProjectConfig } from './hooks/useProjectFiles';
import { useProjectDraft, type ProjectField } from './hooks/useProjectDraft';
import cssClasses from './ProjectSettings.scss';

/** The groups of the page, in their order. Each is also an address within it. */
const SECTIONS = ['general', 'manual', 'merging', 'pushing', 'checks', 'main', 'helpers', 'access', 'tokens', 'remove'] as const;

/** How the save bar names what changed. */
const FIELDS: Record<ProjectField, string> = {
  name: 'projectSettings.general.name',
  turns: 'projectSettings.general.turns',
  policy: 'projectSettings.merge.title',
  push: 'projectSettings.push.title',
};

function ProjectSettings({ data }: { data: ProjectData }) {
  const { t } = useTranslation();
  const { hash } = useLocation();
  const { isLocal } = useEnvironment();
  const { project } = data;
  const { busy, update, setCopyFiles, setHelpers } = useProjectActions(project.id);
  const draft = useProjectDraft(project);
  const config = useProjectConfig(project.id);
  const formId = React.useId();
  // Once there is one, it is beside the project's rules only.
  const hasNoManual = data.brain.manual === 'missing';
  // Another computer decides about it, so nothing else can be changed or is known here.
  const canDecide = decidesHere(project);
  const { handovers } = useMachines();
  // A copy can go without a word to its main. One that was not taken yet may be all there is of the project.
  const canRemove = canDecide || (project.main?.state === 'elsewhere' && !handovers.some(handover => handover.projectId === project.id && isGivenUp(handover)));
  const isShown = (id: (typeof SECTIONS)[number]) => {
    if (id === 'remove') return canRemove;
    if (!canDecide) return id === 'main' || id === 'tokens';
    return id === 'manual' ? hasNoManual : id === 'helpers' || id === 'main' ? LINK_ENABLED : true;
  };
  const sections = SECTIONS.filter(isShown);
  const current = hash.slice(1) || sections[0];

  return (
    <>
      {/* The fields of General belong to it from where they are, so that Enter in one saves. */}
      <form
        id={formId}
        hidden
        noValidate
        onSubmit={event => {
          event.preventDefault();
          if (draft.isValid && draft.changed.length > 0) void update(draft.change);
        }}
      />
      <SectionLayout
        isJump
        label={t('projectSettings.sections')}
        items={sections.map(id => ({ to: { hash: `#${id}` }, label: t(`projectSettings.nav.${id}`), isCurrent: id === current }))}
      >
        {canDecide && (
          <>
            <General
              titleId="general"
              formId={formId}
              name={draft.name}
              turns={draft.turns}
              isNameValid={draft.isNameValid}
              isCountValid={draft.isCountValid}
              onName={draft.setName}
              onTurns={draft.setTurns}
              hasTodos={project.agentTodos}
              busy={busy}
              onTodos={agentTodos => void update({ agentTodos })}
            />
            {hasNoManual && (
              <Group titleId="manual" title={t('manual.title')}>
                <ManualRow data={data} />
              </Group>
            )}
            <Merging
              titleId="merging"
              project={project}
              policy={draft.policy}
              isLocal={isLocal}
              busy={busy}
              onPolicy={draft.setPolicy}
              onReview={leadReviews => update({ leadReviews })}
              onFreshReview={freshReview => update({ freshReview })}
            />
            <Pushing titleId="pushing" project={project} policy={draft.pushPolicy} isLocal={isLocal} onPolicy={draft.setPushPolicy} />
            <Checks titleId="checks" project={project} config={config} />
          </>
        )}
        {LINK_ENABLED && <MainComputer titleId="main" project={project} isLocal={isLocal} />}
        {LINK_ENABLED && canDecide && <Helpers titleId="helpers" project={project} config={config} isLocal={isLocal} busy={busy} onSave={setHelpers} onPlace={runsOn => update({ runsOn })} />}
        {canDecide && <Access titleId="access" project={project} isLocal={isLocal} busy={busy} onCopyFiles={setCopyFiles} />}
        <Tokens titleId="tokens" data={data} />
        {canRemove && <Remove titleId="remove" project={project} />}
      </SectionLayout>
      {canDecide && <SaveBar fields={draft.changed.map(field => t(FIELDS[field]))} formId={formId} isValid={draft.isValid} busy={busy} onDiscard={draft.discard} />}
    </>
  );
}

/** How one project is run: merging, access, commands, checks and worktrees. */
export function ProjectSettingsPage() {
  const { t } = useTranslation();
  return (
    <ProjectPage title={t('projectSettings.title')} description={data => t('projectSettings.description', { name: data.project.name })} className={cssClasses.page}>
      {data => <ProjectSettings data={data} />}
    </ProjectPage>
  );
}
