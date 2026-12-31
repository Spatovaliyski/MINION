import { useAction } from 'hooks/useAction';
import * as React from 'react';
import { AccessService } from 'services/Access';

/** Unpairs this device. The connection notices and leads to the pairing page. */
export const useSignOut: () => { signingOut: boolean; signOut: () => Promise<boolean> } = () => {
  const { busy, run } = useAction();
  const [service] = React.useState(() => new AccessService());
  return { signingOut: busy, signOut: async () => (await run(() => service.signOut())) !== null };
};
