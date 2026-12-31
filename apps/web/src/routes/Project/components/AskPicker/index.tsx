import { LEAD_ROLE, roleAddress, taskAddress, type AgentAddress } from '@orc/contracts';
import { Menu } from 'components/ui/Menu';
import { useCarryDraft } from 'hooks/useDraft';
import { ChevronDown, MessageSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { ProjectData } from 'utils/liveViews';
import { FOCUS_COMPOSER, paths } from 'utils/paths';
import { leadNaming, roleNameOf } from 'utils/roleChats';
import cssClasses from './AskPicker.scss';

/** `name`: whose conversation it is, in a word or two. `label` says all of it. */
type Recipient = { to: AgentAddress; name: string; label: string; path: string };

/**
 * Whom the message is for. Choosing somebody else opens the conversation with them and takes unsent text along.
 * The button only names the role: the top bar shows the title of the task already.
 */
export function AskPicker({ data, to, disabled = false }: AskPicker.Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const carryDraft = useCarryDraft();
  const { id } = data.project;
  const nameOf = (role: string) => roleNameOf(data.roles, role, t);

  const recipients: Recipient[] = [
    { to: 'lead', name: nameOf(LEAD_ROLE), label: t('composer.ask.lead', leadNaming(data.roles, t)), path: paths.role(id, LEAD_ROLE) },
    ...data.roles
      // The one on screen stays, or the list would show somebody else.
      .filter(({ name, active }) => name !== LEAD_ROLE && (active || roleAddress(name) === to))
      .map(({ name, title }): Recipient => ({ to: roleAddress(name), name: title, label: t('composer.ask.role', { role: title }), path: paths.role(id, name) })),
    ...data.tasks.flatMap((task): Recipient[] => {
      const session = data.sessions.find(row => row.taskId === task.id && row.endedAt === null);
      if (!session) return [];
      const name = nameOf(task.role);
      return [{ to: taskAddress(task.id), name, label: t('composer.ask.worker', { role: name, title: task.title }), path: paths.session(id, session.id) }];
    }),
  ];
  const current = recipients.find(recipient => recipient.to === to);

  return (
    <Menu
      label={current?.label ?? t('composer.ask.label')}
      align="start"
      buttonClassName={cssClasses.trigger}
      buttonProps={{ disabled }}
      trigger={
        <>
          <MessageSquare size={14} strokeWidth={1.75} aria-hidden />
          <span className={cssClasses.name}>{current?.name ?? t('composer.ask.label')}</span>
          <ChevronDown className={cssClasses.chevron} size={14} strokeWidth={1.75} aria-hidden />
        </>
      }
      items={recipients.map(({ to: recipient, label, path }) => ({
        id: recipient,
        label,
        chosen: recipient === to,
        onSelect: () => {
          if (recipient === to) return;
          carryDraft(`${id}/${to}`, `${id}/${recipient}`);
          void navigate(path, { state: FOCUS_COMPOSER });
        },
      }))}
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
