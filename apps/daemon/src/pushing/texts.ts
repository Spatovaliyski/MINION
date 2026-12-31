import type { PushProblem } from '@orc/contracts';

/** Why nothing was pushed, as a sentence for the Manager and for an error. The page has its own words. */
export const PROBLEMS: Record<PushProblem, string> = {
  no_remote: 'The repository has no remote, so there is nothing to push to. Only the owner can add one',
  no_upstream: 'The base branch follows no branch of a remote, so there is nothing to push to. Only the owner can set that',
  address: "The remote is a place this app doesn't push to",
  remote_ahead: 'The remote has commits that are not on this computer. The owner has to bring them in first, with git pull',
  refused: 'The remote refused the push',
  unknown_host: "This computer doesn't know the server yet. The owner has to connect to it once with their own Git",
  sign_in: "The remote wants a sign-in, and the owner's Git has none that works without being asked",
  not_found: 'The remote was not found, or the owner may not see it',
  unreachable: 'The remote could not be reached',
  timeout: 'The remote took too long to answer',
  changed: 'The commits or the remote have changed since the owner saw them',
  failed: 'Git could not push',
};
