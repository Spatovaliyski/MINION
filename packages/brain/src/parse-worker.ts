import type { ParseReply, ParseRequest } from './parser-host.ts';
import { readOutline } from './tree-sitter.ts';

const answer = async ({ grammar, text, limits }: ParseRequest): Promise<ParseReply> => {
  try {
    return { outline: await readOutline(grammar, text, limits) };
  } catch (error) {
    const { name, message } = error instanceof Error ? error : new Error(String(error));
    return { error: message.slice(0, 300), isCrash: name === 'RuntimeError' };
  }
};

// Strictly one after another: replies carry no id, their order says which request they answer.
let last = Promise.resolve();
process.on('message', (request: ParseRequest) => {
  last = last.then(async () => void process.send!(await answer(request)));
});
// The daemon is gone, so nobody waits for the rest.
process.on('disconnect', () => process.exit());
