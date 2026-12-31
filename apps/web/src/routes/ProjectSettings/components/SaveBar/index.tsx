import classnames from 'classnames';
import { Button } from 'components/ui/Button';
import { useTranslation } from 'react-i18next';
import cssClasses from './SaveBar.scss';

/**
 * The bar at the foot of a page whose changes are saved together. It is there all the time, out of
 * sight while nothing changed, so that a screen reader hears it arrive.
 */
export function SaveBar({ fields, formId, isValid, busy, onDiscard }: SaveBar.Props) {
  const { t } = useTranslation();
  const isShown = fields.length > 0;

  return (
    <div className={classnames(cssClasses.bar, !isShown && cssClasses.idle)}>
      <p className={cssClasses.message} role="status">
        {isShown && t('projectSettings.unsaved.changed', { fields: new Intl.ListFormat('en').format(fields) })}
      </p>
      {isShown && (
        <div className={cssClasses.answers}>
          <Button kind="ghost" disabled={busy} onClick={onDiscard}>
            {t('projectSettings.unsaved.discard')}
          </Button>
          <Button type="submit" form={formId} kind="primary" loading={busy} disabled={!isValid}>
            {t('projectSettings.save')}
          </Button>
        </div>
      )}
    </div>
  );
}

export namespace SaveBar {
  export interface Props {
    /** The names of what changed, as their labels say them. Empty: nothing to save. */
    fields: readonly string[];
    /** The form that saving submits. */
    formId: string;
    isValid: boolean;
    busy: boolean;
    onDiscard: () => void;
  }
}
