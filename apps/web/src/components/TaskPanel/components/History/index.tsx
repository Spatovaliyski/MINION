import { LEAD_ROLE, roleOf, taskIdOf, type AccountView, type ApprovalView, type Id, type Role, type Sender } from '@orc/contracts';
import { PictureThumbnails } from 'components/PictureThumbnails';
import { Badge } from 'components/ui/Badge';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { storedPictures } from 'utils/pictures';
import { isDangerous } from 'utils/attention';
import { formatDateTime } from 'utils/dateFormat';
import { paths } from 'utils/paths';
import { roleNameOf } from 'utils/roleChats';
import { decidedBy, type HistoryEntry } from '../../history';
import cssClasses from './History.scss';

const senderKey = (sender: Sender): string => `taskPanel.history.from.${taskIdOf(sender) === null ? sender : 'task'}`;

/** An agent wrote the command, and the Manager the reason. */
function Request({ request }: { request: ApprovalView }) {
  const { t } = useTranslation();
  const { detail, status, lead, title } = request;
  const by = decidedBy(request);
  return (
    <>
      <p className={cssClasses.sender}>{t(`taskPanel.history.request.${by === null ? 'expired' : `${by}_${status === 'allowed' ? 'allowed' : 'denied'}`}`)}</p>
      {isDangerous(request) && <Badge tone="danger">{t('needs.kind.danger')}</Badge>}
      {detail.kind === 'command' ? <code className={cssClasses.command}>{detail.command}</code> : <p>{title}</p>}
      {lead?.did === 'passed_on' && <p>{t('taskPanel.history.passed_on')}</p>}
      {lead?.reason && <p className={cssClasses.message}>{lead.reason}</p>}
    </>
  );
}

function Entry({ entry, projectId, accounts, roles }: { entry: HistoryEntry } & Omit<History.Props, 'entries'>) {
  const { t } = useTranslation();
  switch (entry.kind) {
    case 'started': {
      const account = accounts.find(row => row.id === entry.session.accountId)?.alias ?? t('taskPanel.history.account_gone');
      return (
        <p>
          {t('taskPanel.history.started', { account })} <Link className={cssClasses.link} to={paths.session(projectId, entry.session.id)}>
            {t('taskPanel.history.session')}
          </Link>
        </p>
      );
    }
    case 'check':
      return <p>{t('taskPanel.history.check', { name: entry.run.gate, status: t(`taskPanel.checks.status.${entry.run.status}`) })}</p>;
    case 'message': {
      const { sender, body, pictures } = entry.message;
      const role = sender === 'lead' ? LEAD_ROLE : roleOf(sender);
      return (
        <>
          <p className={cssClasses.sender}>{role === null ? t(senderKey(sender)) : roleNameOf(roles, role, t)}</p>
          <p className={cssClasses.message}>{body}</p>
          <PictureThumbnails pictures={storedPictures(pictures)} />
        </>
      );
    }
    case 'request':
      return <Request request={entry.request} />;
    default:
      return <p>{t(`taskPanel.history.${entry.kind}`)}</p>;
  }
}

/** What happened to the task so far, newest first. */
export function History({ entries, ...rest }: History.Props) {
  return (
    <ol className={cssClasses.list}>
      {entries.map(entry => (
        <li key={entry.key} className={cssClasses.entry}>
          <time className={cssClasses.time} dateTime={new Date(entry.at).toISOString()}>
            {formatDateTime(entry.at)}
          </time>
          <div className={cssClasses.what}>
            <Entry entry={entry} {...rest} />
          </div>
        </li>
      ))}
    </ol>
  );
}

export namespace History {
  export interface Props {
    /** From `taskHistory`. */
    entries: readonly HistoryEntry[];
    projectId: Id;
    accounts: readonly AccountView[];
    roles: readonly Role[];
  }
}
