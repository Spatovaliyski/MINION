import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_NAME, APP_SLUG, OrcError } from '@orc/contracts';
import type { Os } from './environment.ts';

interface Command {
  exe: string;
  args: string[];
  verbatim?: boolean;
}

/** Starts something that outlives the call. Resolves when it has started, or when a short launcher has ended well. */
export const launch = ({ exe, args, verbatim }: Command, options: { cwd?: string; env: Record<string, string> }): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(exe, args, { ...options, windowsHide: true, windowsVerbatimArguments: verbatim ?? false, stdio: 'ignore' });
    const failed = (reason: string) => reject(new OrcError('unavailable', `Could not run ${path.basename(exe)}: ${reason}`));
    child.once('error', error => failed(error.message));
    child.once('exit', code => (code === 0 ? resolve() : failed(`it ended with code ${code}`)));
  });

export const openUrlCommand = (url: string, system: Os, systemRoot: string): Command => {
  // Anything else, such as file: or a custom scheme, could start a program.
  if (!URL.canParse(url) || !['http:', 'https:'].includes(new URL(url).protocol)) {
    throw new OrcError('invalid', 'Only web addresses can be opened');
  }
  const { href } = new URL(url);
  return system === 'windows'
    ? { exe: path.win32.join(systemRoot, 'System32', 'rundll32.exe'), args: ['url.dll,FileProtocolHandler', href] }
    : { exe: '/usr/bin/open', args: [href] };
};

const COMMAND_VARIABLE = 'ORC_COMMAND';

/**
 * `start` opens the window; a hidden parent could not. The window closes when the command succeeds and
 * stays open when it fails, so that the reason can be read.
 *
 * Two cmd.exe parse this line after each other, which no quoting survives. So the command travels in a
 * variable and is put in by delayed expansion (/v:on), after all parsing.
 */
export const windowsTerminalCommand = (exe: string, args: string[], systemRoot: string): Command & { env: Record<string, string> } => {
  if ([exe, ...args].some(part => /["\r\n]/.test(part) || part.endsWith('\\'))) throw new OrcError('invalid', 'This command can not be shown in a terminal');
  const cmd = path.win32.join(systemRoot, 'System32', 'cmd.exe');
  const quoted = [exe, ...args].map(part => `"${part}"`).join(' ');
  return {
    exe: cmd,
    args: ['/d', '/s', '/c', `"start "${APP_NAME}" "${cmd}" /d /v:on /s /c "!${COMMAND_VARIABLE}! || pause""`],
    verbatim: true,
    env: { [COMMAND_VARIABLE]: quoted },
  };
};

const shellQuote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** Terminal starts with the owner's own environment, so the script replaces it and then removes itself. */
export const terminalScript = (exe: string, args: string[], options: { cwd: string; env: Record<string, string> }): string => {
  const env = Object.entries(options.env).map(([name, value]) => shellQuote(`${name}=${value}`));
  const command = [...env, ...[exe, ...args].map(shellQuote)].join(' ');
  return `#!/bin/sh\nrm -f -- "$0"\ncd ${shellQuote(options.cwd)} || exit 1\nexec /usr/bin/env -i TERM="$TERM" ${command}\n`;
};

export const macosTerminalCommand = (script: string): Command => {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), `${APP_SLUG}-terminal-`)), `${APP_SLUG}.command`);
  writeFileSync(file, script, { mode: 0o700 });
  return { exe: '/usr/bin/open', args: ['-a', 'Terminal', file] };
};
