import { CONFIG_FILE } from './gates.ts';

/** Where a project's manual begins. The first one that exists counts, a CLAUDE.md often only points to AGENTS.md. */
export const MANUAL_FILES = ['AGENTS.md', 'CLAUDE.md'] as const;

/** What the form for a new task is filled in with. The owner can change all of it before they send it. */
export interface TaskFill {
  title: string;
  brief: string;
  acceptance: string;
}

const FILES = `The files of the manual:
- AGENTS.md: what the project is, its main folders, one quick check, and the 3 to 8 rules that always count. At most about 4,000 characters, because every agent gets it with every request.
- CLAUDE.md: only the line @AGENTS.md
- .ai/rules/<topic>.md: the rules for one area. An agent whose work touches the area reads it. It has to begin like this, with these two fields at the top level:

\`\`\`md
---
description: How payments are rounded and stored
paths:
  - src/payments/**
---
\`\`\`

Keep the paths narrow. Each change of a file they name brings up the question whether the rule is still true.`;

const EVIDENCE = 'Write only what a file in the repository proves, and name that file, without line numbers. Give the reason for each rule in a few words.';

/** For the worker that writes or renews the manual. No other agent gets this. */
export const MANUAL_TASK: TaskFill = {
  title: "Write the project's manual",
  brief: `Write a short manual for the agents that work on this project, or bring the one it has up to date. Change only the files of the manual, no code.

${FILES}

How to go about it:
1. Take over what is there: AGENTS.md, CLAUDE.md, CONTRIBUTING.md and the rule files of other tools. Never drop or weaken a rule without asking first.
2. Read the manifests, the settings of build, linter and tests, the top folders and the entry points.
3. ${EVIDENCE}
4. Write a rule file only for a pattern that you found in two places or more.
5. Name one quick check for use while working. The full checks belong in ${CONFIG_FILE}.
6. Leave out what a formatter or linter enforces, and what ${CONFIG_FILE} says.
7. Ask when two patterns contradict each other. Don't choose one yourself.`,
  acceptance: `Every rule names a file that proves it and gives its reason. AGENTS.md has at most about 4,000 characters.
The summary says what was left out because no file proves it.`,
};

/** The same for notes that the owner wants as rules. Several go into one task, because each costs a session and a run of the checks. */
export const notesTask = (notes: readonly string[]): TaskFill => ({
  title: 'Add notes to the manual',
  brief: `Turn the notes below into rules in the manual of this project. Change only the files of the manual, no code.

${FILES}

How to go about it:
1. Compare each note with the code first. Notes can be old or wrong. Leave out one that the code contradicts, or that the manual says already.
2. ${EVIDENCE} Where only the owner's decision is behind a note, say that instead.
3. Put a rule into AGENTS.md only if it counts for all work. Otherwise it goes into the file for its area.
4. Never drop or weaken a rule that is there without asking first. Ask too when a note contradicts a rule or another note.

The notes:

${notes.map((note, index) => `Note ${index + 1}: ${note.trim()}`).join('\n\n')}`,
  acceptance: 'The summary says for each note where it went, or why it was left out.',
});
