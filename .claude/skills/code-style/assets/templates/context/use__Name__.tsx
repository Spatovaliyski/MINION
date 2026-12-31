import * as React from 'react';

export type __Name__ = {
  /** <What a consumer can ask.> */
  isAllowed: (key: string) => boolean;
  isLoading: boolean;
};

// Nothing in scope: consumers outside the provider fail closed, not crash.
const NONE: __Name__ = {
  isAllowed: () => false,
  isLoading: false,
};

const __Name__Context = React.createContext<__Name__>(NONE);

function Scoped__Name__({ scopeId, children }: __Name__Provider.Props) {
  // Replace with the real data hook for this scope.
  const { allowed, loading } = { allowed: [] as string[], loading: false };

  const value = React.useMemo<__Name__>(
    () => ({ isAllowed: key => allowed.includes(key), isLoading: loading }),
    [allowed, loading]
  );

  return <__Name__Context.Provider value={value}>{children}</__Name__Context.Provider>;
}

/**
 * Reads <what> once for every consumer under it, so the read isn't repeated
 * per component. Fails closed: a failed read denies rather than exposes.
 */
export function __Name__Provider({ scopeId, children }: __Name__Provider.Props) {
  // The read runs on mount only, so another scope needs a fresh instance.
  return (
    <Scoped__Name__ key={scopeId} scopeId={scopeId}>
      {children}
    </Scoped__Name__>
  );
}

export namespace __Name__Provider {
  export interface Props {
    scopeId: string;
    children?: React.ReactNode;
  }
}

/** Read-only view of <what> for the scope in context. */
export const use__Name__ = (): __Name__ => React.useContext(__Name__Context);
