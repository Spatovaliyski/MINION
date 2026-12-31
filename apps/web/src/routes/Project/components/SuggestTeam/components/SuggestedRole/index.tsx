import { LEAD_ROLE, libraryRole } from '@orc/contracts';
import classnames from 'classnames';
import { Badge } from 'components/ui/Badge';
import { TextArea } from 'components/ui/TextArea';
import { TextField } from 'components/ui/TextField';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { DraftRole } from '../../../../hooks/useTeamProposal';
import cssClasses from './SuggestedRole.scss';

/**
 * One proposed role: why it is there, what it may do, and what it is told. Whatever an agent wrote
 * is shown without asking, because its words may come from a file of somebody else.
 */
export function SuggestedRole({ role, onChange }: SuggestedRole.Props) {
  const { t } = useTranslation();
  const isOwn = role.library === null;
  const [unfolded, setUnfolded] = React.useState(isOwn);
  const isLead = role.name === LEAD_ROLE;
  // The controls keep their names while the title is being typed.
  const [firstTitle] = React.useState(role.title);

  return (
    <li className={classnames(cssClasses.role, !role.isChosen && cssClasses.left_out)}>
      <div className={cssClasses.header}>
        <input
          type="checkbox"
          aria-label={t('proposal.include', { name: firstTitle })}
          checked={role.isChosen}
          disabled={isLead}
          onChange={event => onChange({ isChosen: event.target.checked })}
        />
        <TextField
          className={cssClasses.title}
          label={t('proposal.role_title', { name: firstTitle })}
          hideLabel
          maxLength={40}
          error={role.isChosen && role.title.trim() === '' ? t('proposal.title_missing') : undefined}
          disabled={!role.isChosen}
          value={role.title}
          onChange={event => onChange({ title: event.target.value })}
        />
        <Badge>{t(`team.access.${role.access}`)}</Badge>
      </div>
      <p>{role.why}</p>
      {isLead && <p className={cssClasses.hint}>{t('proposal.required')}</p>}
      {role.library !== null && libraryRole(role.library)?.isArt && <p className={cssClasses.hint}>{t('proposal.art')}</p>}
      {isOwn && (
        <div className={cssClasses.differs}>
          <strong>{t('proposal.not_library')}</strong>
          <p>{t('proposal.not_library_hint')}</p>
        </div>
      )}
      {role.added !== null && role.instructions.includes(role.added) && (
        <div className={cssClasses.differs}>
          <strong>{t('proposal.added')}</strong>
          <p className={cssClasses.quote}>{role.added}</p>
        </div>
      )}
      <button
        type="button"
        className={cssClasses.more}
        aria-expanded={unfolded}
        aria-label={t(unfolded ? 'proposal.hide_instructions_of' : 'proposal.show_instructions_of', { name: firstTitle })}
        onClick={() => setUnfolded(open => !open)}
      >
        {t(unfolded ? 'proposal.hide_instructions' : 'proposal.show_instructions')}
      </button>
      {unfolded && (
        <TextArea
          // Nothing that an agent made up may wait below the edge of a field.
          className={isOwn ? cssClasses.whole : undefined}
          label={t('proposal.instructions', { name: firstTitle })}
          hideLabel
          rows={8}
          maxLength={20_000}
          disabled={!role.isChosen}
          value={role.instructions}
          onChange={event => onChange({ instructions: event.target.value })}
        />
      )}
    </li>
  );
}

export namespace SuggestedRole {
  export interface Props {
    role: DraftRole;
    onChange: (patch: Partial<Pick<DraftRole, 'isChosen' | 'title' | 'instructions'>>) => void;
  }
}
