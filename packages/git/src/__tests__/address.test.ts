import { describe, expect, it } from 'vitest';
import { cloneAddressProblem } from '../address.ts';
import { problemIn, progressIn, withoutQuestions } from '../clone.ts';

describe('cloneAddressProblem', () => {
  it.each([
    'https://github.com/owner/project.git',
    'https://example.com:8443/group/project',
    'http://nas.local/project.git',
    'ssh://git@example.com:22/owner/project.git',
    'ssh://[::1]/project.git',
    'git://example.com/project.git',
    'git@github.com:owner/project.git',
    'nas:repositories/project',
    'https://bücher.example/проект.git',
  ])('takes %s', address => expect(cloneAddressProblem(address)).toBeNull());

  it.each([
    // An option, a helper program, or a way to start one.
    '--upload-pack=calc.exe',
    '-uhttps://example.com/a',
    'ext::sh -c calc% >&2',
    'ext::calc',
    'transport::https://example.com/a',
    'ssh://-oProxyCommand=calc/x',
    'ssh://%2DoProxyCommand=calc/x',
    '-oProxyCommand=calc:path',
    'git@-oProxyCommand=calc:path',
    'host:-x',
    // Folders of this computer, however they are dressed up.
    'C:\\code\\project',
    'C:/code/project',
    'c:project',
    '/home/me/project',
    './project',
    '../project',
    'project',
    'folder/of:mine',
    '\\\\server\\share\\project',
    '//server/share/project',
    'file:///C:/code/project',
    'file://server/share',
    // Not an address.
    'https://',
    'https://example.com',
    'https://example.com/a?token=abc',
    'ftp://example.com/a',
    'https://example.com/a b',
    'https://example.com\\@evil.example/a',
    'https://example.com/a\nb',
  ])('refuses %j', address => expect(cloneAddressProblem(address)).toBe('address'));

  it.each([
    'https://user:secret@example.com/a.git',
    'https://ghp_abcdefghijklmnopqrstuvwxyz@github.com/o/a.git',
    'http://me@example.com/a',
    'ssh://git:secret@example.com/a',
    'user:secret@example.com:a',
  ])('refuses the password or token in %s', address => expect(cloneAddressProblem(address)).toBe('credentials'));
});

describe('what Git says while it clones', () => {
  it('reads how far it is', () => {
    expect(progressIn('remote: Counting objects:  50% (1/2)')).toEqual({ phase: 'connecting', percent: 50 });
    expect(progressIn('Receiving objects:  45% (123/273), 1.2 MiB | 1.00 MiB/s')).toEqual({ phase: 'receiving', percent: 45 });
    expect(progressIn('Resolving deltas: 100% (5/5), done.')).toEqual({ phase: 'resolving', percent: 100 });
    expect(progressIn('Updating files:   7% (7/100)')).toEqual({ phase: 'checking_out', percent: 7 });
    expect(progressIn("Cloning into '.'...")).toBeNull();
  });

  it.each([
    ['sign_in', "fatal: could not read Username for 'https://example.com': terminal prompts disabled"],
    ['sign_in', "fatal: Authentication failed for 'https://example.com/a.git/'"],
    ['sign_in', 'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.'],
    ['unknown_host', 'Host key verification failed.\nfatal: Could not read from remote repository.'],
    ['not_found', 'ERROR: Repository not found.\nfatal: Could not read from remote repository.'],
    ['not_found', "fatal: repository 'https://example.com/a.git/' not found"],
  ])('knows %s', (reason, stderr) => expect(problemIn(stderr)).toEqual({ reason, detail: null }));

  it('repeats the last line only where the reason says too little, without a name or token in an address', () => {
    expect(problemIn("Cloning into '.'...\nfatal: unable to access 'https://me:abc@example.com/a/': Could not resolve host: example.com\n")).toEqual({
      reason: 'unreachable',
      detail: "unable to access 'https://example.com/a/': Could not resolve host: example.com",
    });
    expect(problemIn('fatal: No space left on device')).toEqual({ reason: 'failed', detail: 'No space left on device' });
  });

  it('keeps SSH from asking', () => {
    expect(withoutQuestions('ssh')).toBe('ssh -o BatchMode=yes');
    expect(withoutQuestions('"C:/Program Files/OpenSSH/ssh.exe" -i key')).toBe('"C:/Program Files/OpenSSH/ssh.exe" -i key -o BatchMode=yes');
    expect(withoutQuestions('plink.exe -ssh')).toBe('plink.exe -ssh -batch');
    expect(withoutQuestions('my-wrapper')).toBe('my-wrapper');
  });
});
