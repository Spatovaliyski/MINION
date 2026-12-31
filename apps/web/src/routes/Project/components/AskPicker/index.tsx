import { LEAD_ROLE, roleAddress, taskAddress, type AgentAddress } from '@orc/contracts';
import { Select } from 'components/ui/Select';
import { useCarryDraft } from 'hooks/useDraft';
import type * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { ProjectData } from 'utils/liveViews';
import { FOCUS_COMPOSER, paths } from 'utils/paths';
import { leadNaming } from 'utils/roleChats';
import cssClasses from './AskPicker.scss';

type Recipient = { to: AgentAddress; label: string; path: string };

const STEP_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);

/**
 * On Windows these keys choose at once while the list is closed. That would open one conversation
 * after the other, so they open the list instead, where only Enter or a click chooses.
 */
const openInsteadOfStepping = (event: React.KeyboardEvent<HTMLSelectElement>) => {
  const { key, ctrlKey, metaKey, altKey, currentTarget: select } = event;
  if (ctrlKey || metaKey || altKey || (!STEP_KEYS.has(key) && (key.length !== 1 || key === ' '))) return;
  try {
    if (select.matches(':open')) return;
    select.showPicker();
    event.preventDefault();
  } catch {
    // A browser that can't tell or can't open it keeps its own way.
  }
};

/** Whom the message is for. Choosing somebody else opens the conversation with them and takes unsent text along. */
export function AskPicker({ data, to, disabled }: AskPicker.Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const carryDraft = useCarryDraft();
  const { id } = data.project;
  const titleOf = (name: string) => data.roles.find(role => role.name === name)?.title ?? name;

  const recipients: Recipient[] = [
    { to: 'lead', label: t('composer.ask.lead', leadNaming(data.roles, t)), path: paths.role(id, LEAD_ROLE) },
    ...data.roles
      // The one on screen stays, or the list would show somebody else.
      .filter(({ name, active }) => name !== LEAD_ROLE && (active || roleAddress(name) === to))
      .map(({ name, title }): Recipient => ({ to: roleAddress(name), label: t('composer.ask.role', { role: title }), path: paths.role(id, name) })),
    ...data.tasks.flatMap((task): Recipient[] => {
      const session = data.sessions.find(row => row.taskId === task.id && row.endedAt === null);
      if (!session) return [];
      return [{ to: taskAddress(task.id), label: t('composer.ask.worker', { role: titleOf(task.role), title: task.title }), path: paths.session(id, session.id) }];
    }),
  ];

  return (
    <Select
      look="text"
      label={t('composer.ask.label')}
      hideLabel
      className={cssClasses.picker}
      options={recipients.map(({ to: value, label }) => ({ value, label }))}
      value={to}
      // Beside the other controls a long title of a task is cut off.
      title={recipients.find(recipient => recipient.to === to)?.label}
      disabled={disabled}
      onKeyDown={openInsteadOfStepping}
      onChange={event => {
        const next = recipients.find(recipient => recipient.to === event.target.value);
        if (!next) return;
        carryDraft(`${id}/${to}`, `${id}/${next.to}`);
        void navigate(next.path, { state: FOCUS_COMPOSER });
      }}
    />
  );
}

export namespace AskPicker {
  export interface Props {
    data: Pick<ProjectData, 'project' | 'roles' | 'tasks' | 'sessions'>;
    /** Whose conversation is on screen. */
    to: AgentAddress;
    disabled?: boolean;
  }
}
