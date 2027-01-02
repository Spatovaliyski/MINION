import { DIRECT_ROLE, LEAD_ROLE, roleAddress, type AccountView, type AgentAddress, type ProjectMode, type Role } from '@orc/contracts';
import classnames from 'classnames';
import { Button } from 'components/ui/Button';
import { SegmentedControl } from 'components/ui/SegmentedControl';
import { useCarryDraft } from 'hooks/useDraft';
import { useConnection } from 'hooks/useLive';
import { useProjectMode } from 'hooks/useProjectMode';
import { useStoredFlag } from 'hooks/useStoredFlag';
import { ChevronUp, Users } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useTeamActions } from 'routes/Team/hooks/useTeamActions';
import { sortRoles } from 'routes/Team/team';
import type { ProjectData } from 'utils/liveViews';
import { FOCUS_COMPOSER, paths } from 'utils/paths';
import { leadNaming } from 'utils/roleChats';
import { AgentChoices } from './components/AgentChoices';
import { Member } from './components/Member';
import cssClasses from './ChatSetup.scss';

/** Remembered, because the first message of a chat makes this anew, which would fold it while it is used. */
const TEAM_OPEN_KEY = 'minion.chat-team-open';

/** How many of the team work, without the Manager, who always does. */
const useTeamState = (roles: readonly Role[]): string => {
  const { t } = useTranslation();
  const members = roles.filter(({ name }) => name !== LEAD_ROLE);
  const on = members.filter(({ active }) => active).length;
  if (members.length === 0) return t('chatSetup.members_none', leadNaming(roles, t));
  return on === members.length ? t('chatSetup.members_all', { count: on }) : t('chatSetup.members', { on, all: members.length });
};

/**
 * Above the composer: whom to ask, whether the team or one agent alone answers here, and on which account, model and
 * effort. All of it is in the chat itself and counts at once, so there is nothing to open over it or to save.
 */
export function ChatSetup({ data, accounts, to, picker }: ChatSetup.Props) {
  const { t } = useTranslation();
  const teamId = React.useId();
  const navigate = useNavigate();
  const carryDraft = useCarryDraft();
  const { connection } = useConnection();
  const { project, roles, direct } = data;
  const { busy, setMode } = useProjectMode(project.id);
  const { busy: saving, saveRoles } = useTeamActions(project.id);
  const [isOpen, setIsOpen] = useStoredFlag(TEAM_OPEN_KEY, false);
  const teamState = useTeamState(roles);
  const isOnline = connection === 'online';
  // What is on screen, which can be the Manager while the project's chat is the agent's.
  const isDirect = to === roleAddress(DIRECT_ROLE) && direct !== null;

  const choose = async (mode: ProjectMode) => {
    if (mode !== project.mode && !(await setMode(mode))) return;
    carryDraft(`${project.id}/${to}`, `${project.id}/${mode === 'direct' ? roleAddress(DIRECT_ROLE) : 'lead'}`);
    void navigate(paths.lead(project.id), { state: FOCUS_COMPOSER });
  };

  return (
    <div className={cssClasses.setup}>
      {!isDirect && isOpen && (
        <div id={teamId} className={cssClasses.team}>
          <ul className={cssClasses.members} aria-label={t('chatSetup.team')}>
            {sortRoles(roles).map(role => (
              <Member key={role.name} role={role} accounts={accounts} isOnline={isOnline} />
            ))}
          </ul>
          <p className={cssClasses.hint}>
            <span>{t('chatSetup.hint')}</span>
            <Link to={paths.team(project.id)}>{t('chatSetup.more')}</Link>
          </p>
        </div>
      )}
      <div className={cssClasses.bar}>
        <div className={cssClasses.choose}>
          {picker !== undefined && <div className={cssClasses.ask}>{picker}</div>}
          <SegmentedControl<ProjectMode>
            label={t('chatSetup.mode')}
            options={[
              { value: 'team', label: t('chatSetup.team') },
              { value: 'direct', label: t('chatSetup.direct') },
            ]}
            value={isDirect ? 'direct' : 'team'}
            disabled={busy || !isOnline}
            onChange={mode => void choose(mode)}
          />
        </div>
        {isDirect ? (
          <div className={cssClasses.agent}>
            <AgentChoices role={direct} accounts={accounts} disabled={saving || !isOnline} onChange={role => void saveRoles([{ name: DIRECT_ROLE, role }])} />
          </div>
        ) : (
          <Button kind="ghost" size="sm" aria-expanded={isOpen} aria-controls={isOpen ? teamId : undefined} onClick={() => setIsOpen(!isOpen)}>
            <Users size={14} strokeWidth={1.75} aria-hidden />
            {teamState}
            <ChevronUp className={classnames(cssClasses.chevron, isOpen && cssClasses.unfolded)} size={14} strokeWidth={1.75} aria-hidden />
          </Button>
        )}
      </div>
    </div>
  );
}

export namespace ChatSetup {
  export interface Props {
    data: Pick<ProjectData, 'project' | 'roles' | 'direct'>;
    accounts: readonly AccountView[];
    /** Whose conversation is on screen. */
    to: AgentAddress;
    /** Chooses another recipient. Stands before the switch. */
    picker?: React.ReactNode;
  }
}
