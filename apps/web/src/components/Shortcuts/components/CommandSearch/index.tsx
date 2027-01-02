import { DIRECT_ROLE, LEAD_ROLE } from '@orc/contracts';
import { SearchBox } from 'components/SearchBox';
import { useOverview, useProjects } from 'hooks/useLive';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useMatch, useNavigate } from 'react-router';
import { FOCUS_COMPOSER, NEW_TASK, paths } from 'utils/paths';
import { isOver } from 'utils/taskStatus';
import { matching, type Command } from '../../commands';

/** The pages of a project, named as its tabs name them. */
const PROJECT_PAGES = [
  { name: 'sidebar.chat', to: paths.lead },
  { name: 'board.nav', to: paths.board },
  { name: 'teamMap.nav', to: paths.map },
  { name: 'brain.nav', to: paths.brain },
  { name: 'team.nav.team', to: paths.team },
  { name: 'team.nav.memory', to: paths.memory },
  { name: 'team.nav.project', to: paths.projectSettings },
] as const;

const SETTINGS_PAGES = [
  { name: 'settings.general', to: paths.settings },
  { name: 'agents.title', to: paths.agents },
  { name: 'accounts.title', to: paths.accounts },
  { name: 'memory.shared.title', to: paths.notes(null) },
  { name: 'settings.phone', to: paths.phoneSettings },
  { name: 'settings.home_network', to: paths.homeNetworkSettings },
  { name: 'settings.computer_title', to: paths.computerSettings },
] as const;

/** Every page, project, role, open task and common action, with the project on screen first. */
function useCommands({ onNext, onHelp, onClose }: CommandSearch.Props): Command[] {
  const { t } = useTranslation();
  const overview = useOverview();
  const navigate = useNavigate();
  const onScreen = useMatch('/projects/:projectId/*')?.params.projectId;
  const projects = [...(overview?.projects ?? [])].sort((a, b) => Number(b.id === onScreen) - Number(a.id === onScreen));
  // For the roles, which the overview doesn't have.
  const loaded = useProjects(projects.map(project => project.id));

  const go = (to: string, state?: unknown) => () => {
    onClose();
    void navigate(to, { state });
  };
  const action = t('commands.action');

  return [
    ...(onNext ? [{ id: 'next', label: t('commands.next'), hint: action, run: onNext }] : []),
    ...projects.flatMap(({ id, name, mode }) => [
      { id: `new-task:${id}`, label: t('commands.new_task'), hint: name, run: go(paths.board(id), NEW_TASK) },
      { id: `write:${id}`, label: t('commands.write_manager'), hint: name, run: go(paths.role(id, LEAD_ROLE), FOCUS_COMPOSER) },
      ...(mode === 'direct' ? [{ id: `direct:${id}`, label: t('commands.write_direct'), hint: name, run: go(paths.role(id, DIRECT_ROLE), FOCUS_COMPOSER) }] : []),
    ]),
    { id: 'add-project', label: t('sidebar.add_project'), hint: action, run: go(paths.newProject) },
    { id: 'help', label: t('shortcuts.title'), hint: action, run: onHelp },
    ...projects.map(({ id, name }) => ({ id: `project:${id}`, label: name, hint: t('commands.project'), run: go(paths.lead(id)) })),
    ...projects.flatMap(({ id, name }) => PROJECT_PAGES.map(page => ({ id: page.to(id), label: t(page.name), hint: name, run: go(page.to(id)) }))),
    ...SETTINGS_PAGES.map(page => ({ id: page.to, label: t(page.name), hint: t('commands.settings'), run: go(page.to) })),
    ...loaded.flatMap(({ project, roles }) =>
      roles
        // The Manager is under "Write to the Manager".
        .filter(role => role.name !== LEAD_ROLE && role.active)
        .map(role => ({
          id: `role:${project.id}/${role.name}`,
          label: role.title,
          hint: t('commands.role', { project: project.name }),
          run: go(paths.role(project.id, role.name), FOCUS_COMPOSER),
        })),
    ),
    ...projects.flatMap(({ id, name }) =>
      (overview?.tasks ?? [])
        .filter(task => task.projectId === id && !isOver(task))
        .map(task => ({ id: `task:${task.id}`, label: task.title, hint: t('commands.task', { project: name }), run: go(paths.task(id, task.id)) })),
    ),
  ];
}

/** A field that filters, and the results: arrows move, Enter runs. Only opens places, it decides nothing. */
export function CommandSearch(props: CommandSearch.Props) {
  const { t } = useTranslation();
  const [query, setQuery] = React.useState('');
  const results = matching(useCommands(props), query);

  return (
    <SearchBox
      label={t('commands.field')}
      listLabel={t('commands.results')}
      query={query}
      results={results}
      status={results.length === 0 ? t('commands.none') : null}
      onQuery={setQuery}
      onRun={id => results.find(command => command.id === id)?.run()}
    />
  );
}

export namespace CommandSearch {
  export interface Props {
    /** Null while nothing needs the owner. */
    onNext: (() => void) | null;
    onHelp: () => void;
    onClose: () => void;
  }
}
