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
  const { accounts: lent, ...shown } = lending;
  if (lending.mode === 'off') return { ...withoutAccounts(DEFAULT_LENDING), free: 0, lendsToOthers: false, accounts: [] };
  const running = read.openRemoteJobs({ direction: 'in' });
  const free = Math.min(lending.slots - running.filter(job => job.machineId === id).length, read.settings().machine.linkSlots - running.length);
  const accounts = read.accounts().flatMap((account): OfferedAccount[] => {
    const accountKey = accountKeyOf(account);
    if (accountKey === null || !canBeLent(account) || !account.enabled || !lent.includes(account.id)) return [];
    const { provider, auth, status, sandbox, limitedUntil, models } = account;
    const readings = read.quotaReadings(account.id).map(({ label, minutes, usedPct, resetsAt, model, observedAt }) => ({ label, minutes, usedPct, resetsAt, model, observedAt }));
    return [{ accountKey, provider, auth, signedIn: status === 'ready', canWrite: sandbox !== 'needs_setup', sandbox, limitedUntil, models, readings }];
  });
  return { ...shown, free: Math.max(0, free), lendsToOthers: lendsToOthers(read, id), accounts };
};
const withoutAccounts = ({ accounts: _, ...rest }: typeof DEFAULT_LENDING) => rest;

/** For the page. `stateOf`: whether it is connected, which no table knows. */
export const machineViews = (read: Reader, stateOf: (id: Id) => MachineState): MachineView[] => {
  const all = read.machines();
  const names = shownMachineNames(all.toSorted((a, b) => a.pairedAt - b.pairedAt));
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
