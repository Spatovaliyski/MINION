import type { BrainStatus, Id } from '@orc/contracts';
import classnames from 'classnames';
import { Group } from 'components/Group';
import { IconButton } from 'components/ui/IconButton';
import { useFilledTask } from 'hooks/useFilledTask';
import { useMediaQuery } from 'hooks/useMediaQuery';
import { ArrowRight, Plus } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { ProjectPage } from 'routes/Team/components/ProjectPage';
import { paths } from 'utils/paths';
import { AddNote } from './components/AddNote';
import { NoteForm } from './components/NoteForm';
import { NoteList } from './components/NoteList';
import { useNoteActions } from './hooks/useNoteActions';
import cssClasses from './Memory.scss';

// Keep in sync with $breakpoint-compact: below it the form is behind a button in the top bar.
const WIDE_QUERY = '(min-width: 960px)';

/** Says where something else is, with a link to it. */
function Hint({ text, link, to, isLine = false }: { text: string; link: string; to: string; isLine?: boolean }) {
  return (
    <div className={classnames(cssClasses.hint, isLine && cssClasses.line)}>
      <p>{text}</p>
      <Link className={cssClasses.link} to={to}>
        {link}
        <ArrowRight size={14} strokeWidth={1.75} aria-hidden />
      </Link>
    </div>
  );
}

/** Notes are not rules, and this is where the rules are. */
function RulesHint({ projectId }: { projectId: Id }) {
  const { t } = useTranslation();
  return <Hint text={t('memory.rules_hint')} link={t('memory.rules_link')} to={`${paths.team(projectId)}#rules`} />;
}

function AddBeside({ projectId }: { projectId: Id }) {
  const { t } = useTranslation();
  const { busy, create } = useNoteActions();
  return (
    <aside className={cssClasses.side}>
      <Group title={t('memory.add')}>
        <div className={cssClasses.add}>
          <NoteForm projectId={projectId} busy={busy} onCreate={create} />
        </div>
      </Group>
      <RulesHint projectId={projectId} />
    </aside>
  );
}

function ProjectNotes({ projectId, manual }: { projectId: Id; manual: BrainStatus['manual'] }) {
  const openTask = useFilledTask(projectId);
  // Before the first index nobody knows whether there is code that a rule could be about.
  const canHaveManual = manual !== undefined && manual !== 'no_code';
  return <NoteList projectId={projectId} onManual={canHaveManual ? openTask : undefined} />;
}

/** One project's memory. The button that opens the form on a phone is in the frame, so it lives here. */
function ProjectMemory() {
  const { t } = useTranslation();
  const isWide = useMediaQuery(WIDE_QUERY);
  const [isAdding, setIsAdding] = React.useState(false);

  return (
    <ProjectPage
      title={t('memory.title')}
      description={({ project }) => t('memory.description', { name: project.name })}
      actions={!isWide && <IconButton label={t('memory.add')} icon={<Plus size={20} strokeWidth={1.75} />} onClick={() => setIsAdding(true)} />}
    >
      {({ project: { id }, brain }) => (
        <>
          <div className={cssClasses.layout}>
            <div className={cssClasses.notes}>
              <ProjectNotes projectId={id} manual={brain.manual} />
              <Hint isLine text={t('memory.shared.elsewhere')} link={t('memory.shared.open')} to={paths.notes(null)} />
            </div>
            {isWide && <AddBeside projectId={id} />}
          </div>
          <AddNote projectId={id} open={!isWide && isAdding} onClose={() => setIsAdding(false)}>
            <RulesHint projectId={id} />
          </AddNote>
        </>
      )}
    </ProjectPage>
  );
}

/** What the team remembers about a project. The notes for all projects are in the settings. */
export function MemoryPage() {
  const { projectId } = useParams<{ projectId: string }>();
  return <ProjectMemory key={projectId} />;
}
