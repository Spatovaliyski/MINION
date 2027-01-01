import { createHash } from 'node:crypto';
import { CONFIG_FILE, configFileSchema, OrcError, type ProjectConfig } from '@orc/contracts';
import { findJsonProblem } from './json.ts';

/** Rules on top of the schema. Each one stops a file from meaning less than it appears to. */
const extraProblems = ({ baseBranch, setup, gates, protectedPaths }: Omit<ProjectConfig, 'hash'>): string[] => {
  const problems: string[] = [];
  // No program can be started with one, and only then would anyone notice.
  const noNul = (where: string, command: string) => {
    if (command.includes('\0')) problems.push(`${where}: a command can't contain a NUL character`);
  };
  if (setup !== null) noNul('setup', setup);
  gates.forEach((gate, i) => noNul(`gates[${i}].run`, gate.run));
  if (/^-|[\s~^:?*[\\]|\.\./.test(baseBranch)) problems.push('baseBranch: not a branch name');
  protectedPaths.forEach((pattern, i) => {
    if (pattern.includes('\\')) problems.push(`protectedPaths[${i}]: use forward slashes, a backslash would match nothing`);
    if (pattern.startsWith('!')) problems.push(`protectedPaths[${i}]: exceptions with ! are not supported`);
  });
  return problems;
};

const placeOf = (segments: readonly PropertyKey[]) =>
  segments.reduce<string>((text, part) => (typeof part === 'number' ? `${text}[${part}]` : text ? `${text}.${String(part)}` : String(part)), '');

const refuse = (reasons: string[]) => new OrcError('invalid', `${CONFIG_FILE} is not valid. ${reasons.join('; ')}`, { reasons });

/**
 * Over the meaning, not the text: layout, key order and written-out defaults don't change it. Nor does
 * `beforeReview`: it says when a gate runs and not what it proves.
 */
const hashOf = ({ baseBranch, setup, setupTimeoutSec, gates, protectedPaths }: Omit<ProjectConfig, 'hash'>) =>
  createHash('sha256')
    .update(
      JSON.stringify({
        v: 1,
        baseBranch,
        setup,
        setupTimeoutSec,
        gates: gates.map(({ name, run, timeoutSec, exclusive }) => [name, run, timeoutSec, exclusive]),
        protectedPaths: [...protectedPaths].sort(),
      }),
    )
    .digest('hex');

export const parseConfig = (json: string | null): ProjectConfig => {
  let value: unknown = {};
  if (json !== null) {
    // Windows PowerShell writes a byte order mark, which JSON.parse refuses.
    const text = json.replace(/^﻿/, '');
    const problem = findJsonProblem(text);
    if (problem) throw refuse([problem]);
    value = JSON.parse(text);
  }
  const parsed = configFileSchema.safeParse(value);
  if (!parsed.success) {
    throw refuse(parsed.error.issues.map(issue => (issue.path.length ? `${placeOf(issue.path)}: ${issue.message}` : issue.message)));
  }
  const problems = extraProblems(parsed.data);
  if (problems.length > 0) throw refuse(problems);
  return { ...parsed.data, hash: hashOf(parsed.data) };
};
