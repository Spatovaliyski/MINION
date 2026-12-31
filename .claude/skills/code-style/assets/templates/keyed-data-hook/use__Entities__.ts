import { __Entities__Service } from '{{servicesDir}}/__Entities__';
import { useErrorToast } from 'hooks/useErrorToast';
import * as React from 'react';
import { {{authClientName}} } from '{{authClientModule}}';

/**
 * Variant of the data hook for reads whose arguments change while mounted:
 * a stale response must not overwrite a newer one or land after unmount.
 */
export const use__Entities__: (
  scopeId: string,
  filterIds?: string[]
) => {
  __entities__: __Entities__Service.__Entity__[];
  loading: boolean;
  error: boolean;
} = (scopeId, filterIds) => {
  const { toastError } = useErrorToast();
  const [service] = React.useState(() => new __Entities__Service({{authClientName}}));
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState(false);
  const [__entities__, set__Entities__] = React.useState<__Entities__Service.__Entity__[]>([]);

  React.useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        setLoading(true);
        setError(false);
        // Reads only: fanning out writes needs an idempotency story first.
        const result = filterIds?.length
          ? (await Promise.all(filterIds.map(id => service.list(scopeId, id)))).flat()
          : await service.list(scopeId);
        if (!cancelled) {
          set__Entities__(result);
          setLoading(false);
        }
      } catch (error) {
        if (!cancelled) {
          toastError(error);
          setLoading(false);
          setError(true);
        }
      }
    };
    load();

    return () => {
      cancelled = true;
    };
  }, [scopeId, filterIds]);

  return { __entities__, loading, error };
};
