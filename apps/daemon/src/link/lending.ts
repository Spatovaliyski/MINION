import { createHash } from 'node:crypto';
import {
  accountKeyText,
  canBeLent,
  DEFAULT_LENDING,
  shownMachineNames,
  type Id,
  type LinkBody,
  type MachineRecord,
  type MachineState,
  type MachineView,
  type OfferedAccount,
  type Reader,
} from '@orc/contracts';

export const accountKeyOf = (account: Parameters<typeof accountKeyText>[0]): string | null => {
  const text = accountKeyText(account);
  return text === null ? null : createHash('sha256').update(text).digest('hex');
};

const isLending = ({ revokedAt, lending }: MachineRecord): boolean => revokedAt === null && lending.mode !== 'off';

/** Whether this computer works for others than that one. */
export const lendsToOthers = (read: Pick<Reader, 'machines'>, id: Id): boolean => read.machines().some(machine => machine.id !== id && isLending(machine));

/** What this computer tells another one about what it does for it. Nothing about the accounts that it may not use, or about who else there is. */
export const offerTo = (read: Reader, { id, lending }: MachineRecord): LinkBody<'offer'> => {
  // How many slots there are is nothing that it has to know then.
  if (lending.mode === 'off') return { ...DEFAULT_LENDING, slots: 1, free: 0, lendsToOthers: false, accounts: [] };
  const { accounts: lent, ...shown } = lending;
  const slots = read.settings().machine.linkSlots;
  // Also what runs for others, because all of them share the slots.
  const free = Math.max(0, slots - read.openRemoteJobs({ direction: 'in' }).length);
  const accounts = read.accounts().flatMap((account): OfferedAccount[] => {
    const accountKey = accountKeyOf(account);
    if (accountKey === null || !canBeLent(account) || !account.enabled || !lent.includes(account.id)) return [];
    const { provider, auth, status, sandbox, limitedUntil, models } = account;
    const readings = read.quotaReadings(account.id).map(({ label, minutes, usedPct, resetsAt, model, observedAt }) => ({ label, minutes, usedPct, resetsAt, model, observedAt }));
    return [{ accountKey, provider, auth, signedIn: status === 'ready', canWrite: sandbox !== 'needs_setup', sandbox, limitedUntil, models, readings }];
  });
  return { ...shown, slots, free, lendsToOthers: lendsToOthers(read, id), accounts };
};

/** What this computer calls the others, by id. Two never have the same name. */
export const machineNames = (read: Pick<Reader, 'machines'>): ReadonlyMap<Id, string> => shownMachineNames(read.machines().toSorted((a, b) => a.pairedAt - b.pairedAt));

/** For the page. `stateOf`: whether it is connected, which no table knows. */
export const machineViews = (read: Reader, stateOf: (id: Id) => MachineState): MachineView[] => {
  const all = read.machines();
  const names = machineNames(read);
  const own = read.accounts().map(account => ({ id: account.id, key: accountKeyOf(account) }));
  return all.map(({ id, name, system, version, pairedAt, lastSeenAt, revokedAt, revokedWhy, lending, offer }) => {
    const jobs = read.openRemoteJobs({ machineId: id });
    const there = jobs.filter(({ direction }) => direction === 'out').length;
    return {
      id,
      name: names.get(id) ?? name,
      system,
      version,
      state: revokedAt === null ? stateOf(id) : revokedWhy === 'key_copied' ? 'key_copied' : 'unlinked',
      pairedAt,
      lastSeenAt,
      lending,
      offer,
      accounts: read.machineAccounts(id).flatMap(({ accountKey, provider, signedIn, sandbox, limitedUntil }) => {
        const accountId = own.find(({ key }) => key === accountKey)?.id;
        return accountId === undefined ? [] : [{ accountId, provider, status: signedIn ? ('ready' as const) : ('signed_out' as const), sandbox, limitedUntil }];
      }),
      roles: [...new Map(read.projectCopies(id).flatMap(({ roles }) => roles.map(role => [role.name, role] as const))).values()],
      running: { there, here: jobs.length - there },
    };
  });
};
