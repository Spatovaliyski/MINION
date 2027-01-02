import { basename } from 'node:path';
import type { FakeContext, FakeScript, FakeStep } from '../script.ts';
import { compose, learn, look, plan, run, sawPictures, say, think } from './pace.ts';
import { readTask } from './results.ts';
import { SKETCH } from './sketch.ts';

interface Work {
  /** The file of the task, from its brief. */
  file: string;
  /** Without the kind in front. */
  subject: string;
  /** Somebody has seen an earlier version and wants something else. */
  isSecondPass: boolean;
  context: FakeContext;
}

const DESIGN = ['Read how pages are made here', 'Look at the sketch', 'Write the design notes', 'Save what others should know', 'Hand in the notes'];
const PAGE = ['Read the design notes', 'Build the page', 'Check that it runs', 'Hand in the work'];
const TESTS = ['Read the page and its texts', 'Write the tests', 'Run the tests', 'Hand in the work'];

const submit = (file: string, summary: string): FakeStep[] => [
  { type: 'mcp', tool: 'submit_result', input: { summary }, required: true },
  { type: 'done', text: `Submitted ${file}.` },
];

const design = async ({ file, subject, isSecondPass, context }: Work): Promise<FakeStep[]> => {
  const readme = await context.readFile('README.md');
  const link = `[Design of ${subject.replace(/[[\]]/g, '')}](${file})`;
  const notes = `# ${subject}

## Layout

One column, at most 640 px wide, 24 px of space around it. The heading first, then one line per fact.

## Texts

Short and friendly. Every line stands on its own.

## States

- Normal: heading and list.
- Nothing to show: the heading and the line "Nothing here yet."
- On a phone: the same column, 16 px of space around it.
${isSecondPass ? '\n## Changes\n\nLooked at again after the review.\n' : ''}`;
  return [
    say('I will look at what is there first, so that the new part fits in.'),
    plan(DESIGN, 0),
    learn('page-design'),
    learn('plain-words'),
    learn('accessible-pages'),
    look('Glob', 'src/**/*'),
    ...(readme === null ? [] : [look('Read', 'README.md')]),
    plan(DESIGN, 1),
    say('There is a sketch of the page. I will keep to it.'),
    { type: 'tool', name: 'Read', summary: 'docs/design/sketch.png', ms: 500, picture: { data: SKETCH } },
    plan(DESIGN, 2),
    ...compose(file),
    { type: 'write', path: file, content: notes },
    ...(readme === null || readme.includes(link) ? [] : [{ type: 'write', path: 'README.md', content: `${readme.trimEnd()}\n\n${link}\n` } satisfies FakeStep]),
    plan(DESIGN, 3),
    { type: 'mcp', tool: 'save_note', input: { text: `Pages here have one column of at most 640 px. Decided for "${subject.slice(0, 100)}", details in ${file}.` } },
    plan(DESIGN, 4),
    ...submit(file, `Wrote the design notes: layout, texts and states. Read them once more from the view of a developer.`),
  ];
};

const content = async ({ file, subject, isSecondPass, context }: Work): Promise<FakeStep[]> => {
  if (!isSecondPass && !context.memory.has('asked')) {
    context.memory.set('asked', true);
    return [
      say('The task does not say in which tone the texts should be. That is not mine to decide, so I ask.'),
      { type: 'mcp', tool: 'ask_lead', input: { question: `Which tone should the texts of "${subject.slice(0, 200)}" have?`, options: ['Short and friendly', 'Formal'] }, required: true },
      { type: 'done', text: 'Waiting for the answer of the Manager.' },
    ];
  }
  const lines = ['We are here for you every day.', 'Ask us anything, in person or by phone.', 'Nothing here is left out on purpose.'];
  return [
    say('The tone is clear now. I am writing the texts.'),
    ...compose(file, 2000),
    { type: 'write', path: file, content: `export const content = ${JSON.stringify({ title: subject, lines }, null, 2)};\n` },
    look('Bash', `node --check ${file}`),
    ...submit(file, `Wrote the title and ${lines.length} lines, short and friendly as the Manager decided.`),
  ];
};

/** Nobody can tell from its text what it would delete. Only asked about, and never run. */
const clearBuild: FakeStep = {
  type: 'approval',
  title: 'Clear the last build',
  detail: { kind: 'command', command: 'rm -rf "$BUILD_DIR"', cwd: null, shell: 'bash' },
  allowed: [say('The old build is gone. I can go on.')],
  denied: [say('I go on without clearing the old build.')],
};

const page = async ({ file, isSecondPass, context }: Work): Promise<FakeStep[]> => {
  // The first version leaves out something that matters, so that a review has something to find.
  const escape = isSecondPass
    ? "const escape = text => String(text).replace(/[&<>\"']/g, sign => `&#${sign.codePointAt(0)};`);"
    : '// TODO: escape the text, so that it cannot run as HTML\nconst escape = text => String(text);';
  const code = `${escape}

export const renderPage = ({ title, lines }) => {
  const items = lines.map(line => \`<li>\${escape(line)}</li>\`).join('');
  const list = lines.length > 0 ? \`<ul>\${items}</ul>\` : '<p>Nothing here yet.</p>';
  return \`<main><h1>\${escape(title)}</h1>\${list}</main>\`;
};
`;
  return [
    say(isSecondPass ? 'I see what is missing. I am adding it.' : 'I have the design. I am building the page.'),
    plan(PAGE, 0),
    isSecondPass ? look('Read', file) : look('Glob', 'src/**/*'),
    plan(PAGE, 1),
    think(1000),
    ...compose(file, 3000),
    { type: 'write', path: file, content: code },
    // With full access the Manager decides about it. In the other modes the demo has enough to ask already.
    ...(context.request.access === 'full' && !isSecondPass ? [clearBuild] : []),
    plan(PAGE, 2),
    look('Bash', `node --check ${file}`),
    plan(PAGE, 3),
    ...submit(file, isSecondPass ? 'The text is escaped now, and the TODO is gone.' : 'The page renders a heading and a list, and says so when there is nothing to show.'),
  ];
};

const tests = async ({ file }: Work): Promise<FakeStep[]> => [
  say('Both parts are here, so I can try them together.'),
  plan(TESTS, 0),
  look('Read', file.replace('page.test', 'page')),
  look('Read', file.replace('page.test', 'content')),
  plan(TESTS, 1),
  ...compose(file),
  {
    type: 'write',
    path: file,
    content: `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { content } from './content.mjs';
import { renderPage } from './page.mjs';

test('shows one item for each line', () => {
  assert.equal(renderPage(content).match(/<li>/g).length, content.lines.length);
});

test('says so when there is nothing to show', () => {
  assert.match(renderPage({ title: 'Empty', lines: [] }), /Nothing here yet/);
});
`,
  },
  plan(TESTS, 2),
  run(`node --test ${file}`, ['✔ shows one item for each line (1.2 ms)', '✔ says so when there is nothing to show (0.3 ms)', 'tests 2', 'pass 2', 'fail 0'], 3000),
  plan(TESTS, 3),
  ...submit(file, 'Two tests: one item for each line, and the text for an empty page.'),
];

/** For a task that ends in a report: reads, and hands in a text. */
const findings = async ({ subject, isSecondPass, context }: Work): Promise<FakeStep[]> => {
  const readme = await context.readFile('README.md');
  const report = `# ${subject}

**In short:** the project is small and has no page like this yet, so nothing has to be replaced.

## What is there

| Place | What it is |
| --- | --- |
| \`src/\` | Plain JavaScript modules, without a build step |
| \`README.md\` | ${readme === null ? 'Missing' : 'Names the parts, so new ones should be added there'} |

## What to look out for

1. Texts are kept apart from the page that shows them.
2. Text of visitors must be escaped before it becomes HTML.

I did not run anything, so this comes from reading alone.
${isSecondPass ? '\n## Added after the review\n\nI looked at the project once more. The points above still hold.\n' : ''}`;
  return [
    say('Nothing to change here. I read the project and write down what the others need.'),
    look('Glob', 'src/**/*'),
    ...(readme === null ? [] : [look('Read', 'README.md')]),
    think(2500),
    { type: 'mcp', tool: 'submit_result', input: { summary: 'The project has no page like this yet. New parts fit in beside what is there.', report }, required: true },
    { type: 'done', text: 'Handed in the report.' },
  ];
};

/** For tasks that the demo Manager didn't write. */
const anything = async ({ file, subject, context }: Work): Promise<FakeStep[]> => [
  say('I have the task. Writing the file now.'),
  think(1500),
  { type: 'write', path: file, content: `# ${subject}\n\nWritten by the demo team in turn ${context.request.turnId}.\n` },
  ...submit(file, `Wrote ${file} and read it back.`),
];

const KINDS: [RegExp, (work: Work) => Promise<FakeStep[]>][] = [
  [/^docs\/design\/[\w.-]+\.md$/, design],
  [/^src\/[\w-]+\/content\.mjs$/, content],
  [/^src\/[\w-]+\/page\.mjs$/, page],
  [/^src\/[\w-]+\/page\.test\.mjs$/, tests],
];

/** Knows its task only from the tools and the prompt, like a real agent. */
export const workerScript: FakeScript = {
  name: 'demo-worker',
  match: { role: 'worker' },
  told: message => [say(`Understood, I take that along: ${message.split('\n> ')[1] ?? 'your message'}`)],
  steps: [
    think(1200),
    { type: 'mcp', tool: 'get_task', input: {}, saveAs: 'task' },
    {
      type: 'next',
      steps: context => {
        const { prompt, cwd } = context.request;
        const task = readTask(context.saved.get('task'));
        const named = /`((?:docs|src)\/[\w./-]+)`/.exec(task.brief ?? prompt)?.[1] ?? '';
        const work = task.isReport ? findings : (KINDS.find(([pattern]) => pattern.test(named))?.[1] ?? anything);
        const subject = (task.title ?? 'Demo task').replace(/^\w+: /, '');
        const isSecondPass = /^(The Manager wrote|The reviewer of your change wrote|The app reports|The owner wrote)/m.test(prompt);
        const file = work === anything ? `demo/${basename(cwd)}.md` : named;
        return work({ file, subject, isSecondPass, context }).then(steps => [...sawPictures(context.request), ...steps]);
      },
    },
  ],
};
