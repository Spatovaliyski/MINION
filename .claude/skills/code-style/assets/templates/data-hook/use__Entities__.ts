import { __Entities__Service } from '{{servicesDir}}/__Entities__';
import { useErrorToast } from 'hooks/useErrorToast';
import * as React from 'react';
import { {{authClientName}} } from '{{authClientModule}}';

export type __Entities__ = Record<string, __Entities__Service.__Entity__>;

/**
 * Owns the read of a scope's __entities__: loading, error and the user-facing
 * toast. Callers get state, never the service.
 */
export const use__Entities__: (scopeId: string) => {
  __entities__: __Entities__;
  loading: boolean;
  error: boolean;
  /** Reloads without the loading state; resolves `null` when it fails. */
  refetch: () => Promise<__Entities__ | null>;
} = scopeId => {
  const { toastError } = useErrorToast();

  // One instance per mount, built lazily.
  const [service] = React.useState(() => new __Entities__Service({{authClientName}}));

  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState(false);
  const [__entities__, set__Entities__] = React.useState<__Entities__>({});

  const toMap = (list: __Entities__Service.__Entity__[]): __Entities__ =>
    list.reduce((p, c) => ({ ...p, [c.id]: c }), {});

  const load = async () => {
    setLoading(true);
    setError(false);
    try {
      set__Entities__(toMap(await service.list(scopeId)));
    } catch (error) {
      setError(true);
      set__Entities__({});
      toastError(error);
    }
    setLoading(false);
  };

  const refetch = async () => {
    try {
      const fresh = toMap(await service.list(scopeId));
      set__Entities__(fresh);
      setError(false);
      return fresh;
    } catch (error) {
      toastError(error);
      return null;
    }
  };

  React.useEffect(() => {
    load();
  }, []);

  return { __entities__, loading, error, refetch };
};
