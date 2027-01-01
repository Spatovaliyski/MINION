import type { FakeScript } from '../script.ts';
import { look, plan, say } from './pace.ts';

/**
 * Only the newest message counts. After a stopped or failed turn the prompt also repeats the
 * messages of that turn, and the owner could otherwise never get away from a command.
 */
const command = (name: string): RegExp => new RegExp(`/demo ${name}\\b(?![^]*^The owner wrote)`, 'm');

/** Messages that make the demo agent show one particular behaviour. */
export const commandScripts: FakeScript[] = [
  {
    name: 'demo-approval',
    match: { prompt: command('approval') },
    steps: [
      plan(['Look at the package', 'Try out the release', 'Say what came out of it'], 1),
      say('I would like to run a command that needs your approval.'),
      {
        type: 'approval',
        title: 'Run a command',
        detail: { kind: 'command', command: 'npm publish --dry-run', cwd: null, shell: 'bash' },
        allowed: [look('Bash', 'npm publish --dry-run'), say('Allowed. The dry run finished.')],
        denied: [say('Denied. I will leave it alone.')],
      },
    ],
  },
  {
    // Only the text of a command. Nothing in the demo runs one.
    name: 'demo-danger',
    match: { prompt: command('danger') },
    steps: [
      say('I want to make room, so I would like to delete a folder outside of the project.'),
      {
        type: 'approval',
        title: 'Run a command',
        detail: { kind: 'command', command: 'cd .. && rm -rf ./old-photos', cwd: null, shell: 'bash' },
        allowed: [say('Allowed. This is a demo, so I only say that I did it.')],
        denied: [say('Not allowed. I leave that folder alone and go on without it.')],
      },
    ],
  },
  {
    name: 'demo-unchanged',
    match: { prompt: command('unchanged') },
    steps: [
      look('Grep', 'colours'),
      say('Everything is already as the task asks for it, so I change nothing.'),
      { type: 'mcp', tool: 'submit_result', input: { summary: 'Nothing had to change: everything is already as the task asks for it.' } },
    ],
  },
  {
    name: 'demo-limit',
    match: { prompt: command('limit') },
    steps: [
      say('Starting on it.'),
      { type: 'quota', windows: [{ label: '5h', minutes: 300, usedPct: 100, resetsInMs: 30 * 60_000 }] },
      { type: 'limit', resetsInMs: 30 * 60_000 },
    ],
  },
  { name: 'demo-error', match: { prompt: command('error') }, steps: [{ type: 'error', text: 'Simulated provider error.' }] },
  { name: 'demo-crash', match: { prompt: command('crash') }, steps: [{ type: 'crash', partialText: 'I was about to ' }] },
  {
    name: 'demo-hang',
    match: { prompt: command('hang') },
    steps: [
      plan(['Look at what is there', 'Work until you press Stop', 'Say what came out of it'], 0),
      look('Glob', '**/*.md'),
      say('This one runs until you press Stop.'),
      plan(['Look at what is there', 'Work until you press Stop', 'Say what came out of it'], 1),
      { type: 'hang' },
    ],
  },
];

export const chattyScript: FakeScript = {
  name: 'demo-chatty',
  steps: [
    say('Hello. I am the demo agent, so nothing here uses your quota. Let me look around first.'),
    look('Glob', '**/*.md'),
    look('Read', 'README.md'),
    look('Grep', 'TODO'),
    say(
      'I read a few files. A real agent would now answer in detail.\n\n' +
        'Try "/demo approval", "/demo danger", "/demo unchanged", "/demo limit", "/demo error", "/demo crash" or "/demo hang" to see those states.',
    ),
    { type: 'quota', windows: [{ label: '5h', minutes: 300, usedPct: 24, resetsInMs: 3 * 3600_000 }] },
    { type: 'done', text: 'Done looking around.' },
  ],
};
