import { createHash } from 'node:crypto';
import type { Board } from './results.ts';

/** What the owner asked for, as the demo team writes it down. */
export interface Goal {
  /** One line, for titles. */
  title: string;
  text: string;
  /** Names the files. */
  slug: string;
}

export const goalOf = (message: string): Goal => {
  const line = message.trim().split('\n', 1)[0]!.replace(/[`"]/g, '').replace(/[\s.!:;,]+$/, '');
  const title = line.length > 70 ? `${line.slice(0, 69)}…` : line || 'A small page';
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-|-$/g, '');
  // A goal in another script would leave nothing for the name of a file.
  return { title, text: message.trim(), slug: slug || `page-${createHash('sha256').update(title).digest('hex').slice(0, 8)}` };
};

/** The newest message of the owner in a prompt of packages/core. */
export const ownerMessage = (prompt: string): string | null => {
  const quoted = [...prompt.matchAll(/^The owner wrote[^\n]*:\n((?:>[^\n]*(?:\n|$))+)/gm)].at(-1)?.[1];
  return quoted?.replace(/^> ?/gm, '').trim() || null;
};

export interface PlannedTask {
  title: string;
  brief: string;
  acceptance: string;
  role: string;
  /** Only for one that finds something out and changes nothing. */
  kind?: 'report';
  /** Only where the board offers one. */
  model?: string;
  /** Places in the plan. */
  after: number[];
}

export const filesOf = (slug: string) => ({
  design: `docs/design/${slug}.md`,
  content: `src/${slug}/content.mjs`,
  page: `src/${slug}/page.mjs`,
  test: `src/${slug}/page.test.mjs`,
});

/** By name, for the lists of `sampleModels`. A real Manager reads the descriptions. */
const STRONG = /opus|astra/;
const SMALL = /haiku|luna/;

/** Which model a task gets, if its role leaves that to the Manager. */
const modelOf = (roles: Board['roles'], role: string, kind: RegExp): Pick<PlannedTask, 'model'> => {
  const model = roles.find(({ name }) => name === role)?.models.find(id => kind.test(id));
  return model === undefined ? {} : { model };
};

/**
 * First somebody looks at what is there and reports. Then the design, then two parts that can be built side by side, by different roles if there are any,
 * and tests at the end. Nobody touches the file of another task.
 */
export const planFor = (goal: Goal, roles: Board['roles']): PlannedTask[] => {
  const writers = roles.filter(({ onlyReports }) => !onlyReports);
  const find = (pattern: RegExp) => writers.filter(({ name, title }) => pattern.test(`${name} ${title}`)).map(({ name }) => name);
  const [designer] = find(/design/i);
  const [tester] = find(/test|qa\b/i);
  const others = writers.map(({ name }) => name).filter(name => name !== designer && name !== tester);
  const [first = tester ?? designer, second = first] = others;
  if (first === undefined || second === undefined) return [];

  const files = filesOf(goal.slug);
  const closing = `Touch no other file.\n\nThis is what the owner asked for:\n${goal.text}`;
  const tasks: PlannedTask[] = [
    {
      title: `Findings: ${goal.title}`,
      brief: `Look at how this project is built and what is there already that the others need to know. Change nothing.\n\nThis is what the owner asked for:\n${goal.text}`,
      acceptance: 'The report says which files matter, what can be used again, and what to look out for.',
      // Somebody who may only read is free for this while the others build.
      role: roles.find(({ onlyReports }) => onlyReports)?.name ?? first,
      kind: 'report',
      after: [],
    },
  ];
  if (designer !== undefined) {
    tasks.push({
      title: `Design: ${goal.title}`,
      brief: `Decide how this should look and work. Write it to \`${files.design}\`: layout, wording and states. If there is a README.md, link the notes there. ${closing}`,
      acceptance: `${files.design} names the layout, the texts and the states, so that a developer has nothing to guess.`,
      role: designer,
      after: [0],
    });
  }
  const design = [tasks.length - 1];
  const follow = designer === undefined ? '' : ` Follow the design notes in ${files.design}.`;
  const built = tasks.length;
  tasks.push(
    {
      title: `Content: ${goal.title}`,
      brief: `Write the texts to \`${files.content}\` and export them as \`content\`, with a \`title\` and \`lines\`.${follow} Another task builds the page that shows them. ${closing}`,
      acceptance: `${files.content} exports \`content\` with a title and at least one line.`,
      role: first,
      ...modelOf(roles, first, SMALL),
      after: design,
    },
    {
      title: `Page: ${goal.title}`,
      brief: `Build the page in \`${files.page}\`: export \`renderPage(content)\`, which returns HTML. \`content\` has a \`title\` and \`lines\`, both plain text that must be escaped.${follow} Another task writes the texts. ${closing}`,
      acceptance: `renderPage returns a heading and a list, and text such as "<b>" is shown, not run.`,
      role: second,
      ...modelOf(roles, second, STRONG),
      after: design,
    },
  );
  if (tester !== undefined) {
    tasks.push({
      title: `Tests: ${goal.title}`,
      brief: `Prove that the page works. Write tests for ${files.content} and ${files.page} to \`${files.test}\`, for \`node --test\`. ${closing}`,
      acceptance: `node --test ${files.test} passes.`,
      role: tester,
      after: [built, built + 1],
    });
  }
  return tasks;
};
