import type { ModelInfo, SessionView, TaskView } from '@orc/contracts';
import { Facts } from 'components/Facts';
import { useTranslation } from 'react-i18next';
import { endOfPath, shortBranch } from 'utils/folderName';
import { setupText } from 'utils/turnSetup';

/** Where the work of a task is and how far it is from the base branch, as far as the daemon has counted it. */
export function Workspace({ task: { branch, worktree, facts, mergeSha, state }, base, session, models }: Workspace.Props) {
  const { t } = useTranslation();
  // A merged one is part of the base, so nothing is ahead or behind any more.
  const isOpen = mergeSha === null && state !== 'merged';
  const skills = session?.skills?.join(', ') ?? '';
  const list: Facts.Fact[] = [
    ...(branch ? [{ name: t('facts.branch'), value: t('facts.branch_into', { branch: shortBranch(branch), base }), full: branch, copy: branch }] : []),
    ...(facts && facts.fileCount > 0 ? [{ name: t('facts.changes'), value: t('facts.size', { count: facts.fileCount, added: facts.added, removed: facts.removed }) }] : []),
    ...(facts && isOpen && facts.conflicts.length > 0 ? [{ name: t('facts.conflicts'), value: facts.conflicts.join(', '), isWarning: true }] : []),
    ...(facts && isOpen && facts.behind > 0 ? [{ name: t('facts.behind'), value: t('facts.behind_by', { count: facts.behind, base }) }] : []),
    ...(worktree ? [{ name: t('facts.folder'), value: endOfPath(worktree), full: worktree, copy: worktree }] : []),
    ...(session?.setup ? [{ name: t('facts.model'), value: setupText(session.setup, models, t) }] : []),
    ...(skills ? [{ name: t('facts.skills'), value: skills }] : []),
  ];
  return <Facts facts={list} label={t('facts.workspace')} />;
}

export namespace Workspace {
  export interface Props {
    task: Pick<TaskView, 'branch' | 'worktree' | 'facts' | 'mergeSha' | 'state'>;
    /** The branch that it is merged into. */
    base: string;
    /** The latest one of its agent. */
    session: SessionView | undefined;
    /** Of the account of that session, for the names. */
    models: readonly ModelInfo[];
  }
}
