import { Button } from '{{designSystem}}';
import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import { __Entities__Service } from '{{servicesDir}}/__Entities__';
import { use__Entities__ } from 'hooks/use__Entities__';
import * as React from 'react';
import { useTranslation } from '{{i18n}}';
import { useParams } from '{{router}}';
import cssClasses from './__Name__.scss';
import { Loading } from './__Name__.skeleton';

// Page configuration as data: adding an option is one line.
const SORTING = {
  name: (a: __Entity__, b: __Entity__) => a.name.localeCompare(b.name),
};

/**
 * <What the page is for, who sees it.>
 */
export function __Name__() {
  const { t } = useTranslation();
  const { scopeId } = useParams<{ scopeId: string }>();
  const { __entities__, loading, error } = use__Entities__(scopeId);

  if (loading) {
    return <Loading />;
  }

  if (error) {
    // the hook already told the user what failed
    return <EmptyPlaceholder message={t('__name-kebab__.error')} />;
  }

  const sorted = Object.values(__entities__).sort(SORTING.name);

  return (
    <div className={cssClasses.page}>
      <div className={cssClasses.bar}>
        <Button kind="success">{t('__name-kebab__.create')}</Button>
      </div>
      {sorted.length === 0 ? (
        <EmptyPlaceholder message={t('__name-kebab__.empty')} />
      ) : (
        <ul className={cssClasses.list}>
          {sorted.map(__entity__ => (
            <li key={__entity__.id}>{__entity__.name}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

type __Entity__ = __Entities__Service.__Entity__;
