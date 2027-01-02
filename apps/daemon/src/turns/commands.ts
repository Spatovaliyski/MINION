import { realpathSync } from 'node:fs';
import path from 'node:path';
import { rememberable } from '@orc/core';
import type { RememberedCommand, TurnApprovalDetail } from '@orc/contracts';
import { redact } from '../redact.ts';

/** The adapters put these in place of the token of a turn, so the text is no longer what runs. */
const STAND_IN = /\[(removed|hidden|redacted)\]/;
/** Whether the owner and the Manager would see less than what runs. */
export const holdsSecret = (text: string): boolean => STAND_IN.test(text) || redact(text) !== text;

/** The way from `root` to `place`, with `/`. Null when it leads out. */
const within = (root: string, place: string): string | null => {
  const way = path.relative(root, place);
  return path.isAbsolute(way) || way.split(path.sep)[0] === '..' ? null : way.replaceAll(path.sep, '/');
};

/** Also follows links, because an agent can make one that leads out of its folder. */
const folderOf = (root: string, cwd: string | null): string | null => {
  // First by name: an agent can name a folder on another computer, and only looking at it takes long.
  if (cwd === null || !path.isAbsolute(cwd) || within(root, cwd) === null) return null;
  try {
    return within(realpathSync.native(root), realpathSync.native(cwd));
  } catch {
    return null;
  }
};

/** The rule that would allow exactly this command in every task of the project. Null when it always has to ask. */
export const ruleFor = (turn: { access: string; cwd: string }, detail: TurnApprovalDetail): RememberedCommand | null => {
  // Neither what is dangerous nor what nobody can tell may be allowed for good.
  if (turn.access !== 'write' || detail.kind !== 'command' || detail.shell === undefined || detail.danger) return null;
  const { shell, command, cwd } = detail;
  return rememberable({ shell, command, folder: folderOf(turn.cwd, cwd) }, holdsSecret);
};
