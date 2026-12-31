import * as React from 'react';

export type ToastKind = 'success' | 'error' | 'info';
export type Toast = { kind: ToastKind; message: string };
export type ToastApi = { addToast: (toast: Toast) => void };

// Outside a provider there is nowhere to show anything, so adding does nothing.
export const ToastContext = React.createContext<ToastApi>({ addToast: () => {} });

/** The app's one notification mechanism. The provider is components/Toaster. */
export const useToast = (): ToastApi => React.useContext(ToastContext);
