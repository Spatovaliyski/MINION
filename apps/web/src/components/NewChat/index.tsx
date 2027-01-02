import { DIRECT_ROLE, LEAD_ROLE, type Id, type Role } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { useDecisions } from 'hooks/useDecisions';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { FOCUS_COMPOSER, paths } from 'utils/paths';
import { leadNaming, roleNameOf } from 'utils/roleChats';

/** What starting over is called and does, by whose conversation it is. Without a team a new one is blank. */
const NEW_CHAT: Partial<Record<string, string>> = { [LEAD_ROLE]: 'session.new_chat', [DIRECT_ROLE]: 'session.new_direct_chat' };
const keyOf = (role: string) => NEW_CHAT[role] ?? 'session.new_role_chat';
const namingOf = (roles: readonly Role[], role: string, t: TFunction) => ({ role: roleNameOf(roles, role, t), ...leadNaming(roles, t) });

/** For what opens the question, which has the same name. */
export const newChatName = (roles: readonly Role[], role: string, t: TFunction): string => t(keyOf(role), namingOf(roles, role, t));

/** Asks whether the conversation with a role should start over, then leads to the new one, ready to be written to. Works from every page. */
export function NewChat({ projectId, roles, role, open, onClose }: NewChat.Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { busy, startNewChat } = useDecisions();
  const name = newChatName(roles, role, t);

  const start = async () => {
    if (!(await startNewChat(projectId, role))) return;
    onClose();
    const next = paths.role(projectId, role);
    // The address can be that of the old chat, and "back" shouldn't lead there. To any other page it should.
    const isInChat = pathname === paths.lead(projectId) || pathname === next || pathname.startsWith(paths.session(projectId, ''));
    void navigate(next, { replace: isInChat, state: FOCUS_COMPOSER });
  };

  return (
    <Dialog
      open={open}
      title={name}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t('session.cancel')}</Button>
          <Button kind="primary" loading={busy} onClick={() => void start()}>
            {name}
          </Button>
        </>
      }
    >
      <p>{t(`${keyOf(role)}_hint`, namingOf(roles, role, t))}</p>
    </Dialog>
  );
}

export namespace NewChat {
  export interface Props {
    projectId: Id;
    roles: readonly Role[];
    /** Whose conversation starts over. */
    role: string;
    open: boolean;
    onClose: () => void;
  }
}
