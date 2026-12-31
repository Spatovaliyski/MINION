import { useTranslation } from 'react-i18next';
import cssClasses from './LocalOnly.scss';

/** Says why the buttons that point at it don't work on this device. */
export function LocalOnly({ id }: LocalOnly.Props) {
  const { t } = useTranslation();
  return (
    <p id={id} className={cssClasses.note}>
      {t('accounts.local_only')}
    </p>
  );
}

export namespace LocalOnly {
  export interface Props {
    id?: string;
  }
}
