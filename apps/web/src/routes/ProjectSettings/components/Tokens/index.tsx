import { Group } from 'components/Group';
import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import { Row } from 'components/Row';
import { TOKEN_GROUPS, TokenLine } from 'components/TokenTotals';
import { Button } from 'components/ui/Button';
import { Skeleton } from 'components/ui/Skeleton';
import { useProjectUsageState } from 'hooks/useProjectUsage';
import { Coins } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ProjectData } from 'utils/liveViews';
import { formatTokensShort } from 'utils/quantity';
import { tokenSum } from 'utils/tokenTotals';
import cssClasses from './Tokens.scss';

/** Enough to find the running goal and those just before it. Older ones are below their message in the chat. */
const GOALS_SHOWN = 5;

/**
 * What the project has used so far, as a table that is always open. Below it the latest goals, each
 * with who used its tokens: the Manager's chat shows a goal only in the session that has its message.
 */
export function Tokens({ titleId, data }: Tokens.Props) {
  const { t } = useTranslation();
  const { usage, isFailed, retry } = useProjectUsageState(data.project.id, data.sessions);
  const groups = usage?.groups ?? [];
  const { unreported } = tokenSum(groups);

  return (
    <Group titleId={titleId} title={t('tokens.title')} description={t('tokens.project.hint')}>
      {!usage && !isFailed && (
        <div role="status" aria-label={t('common.loading')}>
          <Skeleton shape="row" />
        </div>
      )}
      {isFailed && (
        <Row label={<span role="alert">{t('projectSettings.tokens_failed')}</span>}>
          <Button size="sm" onClick={retry}>
            {t('projectSettings.tokens_again')}
          </Button>
        </Row>
      )}
      {usage && groups.length === 0 && <EmptyPlaceholder isRow icon={Coins} message={t('projectSettings.tokens_none')} />}
      {usage && groups.length > 0 && (
        <table className={cssClasses.table}>
          <thead>
            <tr>
              <th scope="col">{t('tokens.who')}</th>
              <th scope="col">{t('tokens.new_input')}</th>
              <th scope="col">{t('tokens.reused')}</th>
              <th scope="col">{t('tokens.output')}</th>
            </tr>
          </thead>
          <tbody>
            {groups.map(group => (
              <TokenLine key={group.group} name={t(TOKEN_GROUPS[group.group])} groups={[group]} format={formatTokensShort} />
            ))}
            {groups.length > 1 && <TokenLine name={t('tokens.all')} groups={groups} format={formatTokensShort} />}
          </tbody>
          {usage.goals.length > 0 && (
            <tbody>
              <tr className={cssClasses.latest}>
                <th scope="rowgroup" colSpan={4}>
                  {t('tokens.latest_goals')}
                </th>
              </tr>
            </tbody>
          )}
          {usage.goals.slice(0, GOALS_SHOWN).map(goal => (
            <tbody key={goal.messageId}>
              <TokenLine className={cssClasses.goal} name={goal.title || t('tokens.pictures_only')} groups={goal.groups} format={formatTokensShort} />
              {goal.groups.map(group => (
                <TokenLine key={group.group} className={cssClasses.part} name={t(TOKEN_GROUPS[group.group])} groups={[group]} format={formatTokensShort} />
              ))}
            </tbody>
          ))}
        </table>
      )}
      {groups.length > 0 && (
        <div className={cssClasses.notes}>
          {unreported > 0 && <p className={cssClasses.warning}>{t('tokens.unreported', { count: unreported })}</p>}
          <p>
            {t('tokens.meaning')} {t('tokens.limits')}
          </p>
        </div>
      )}
    </Group>
  );
}

export namespace Tokens {
  export interface Props {
    titleId: string;
    data: ProjectData;
  }
}
