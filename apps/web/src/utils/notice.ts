import { WENT_BACK } from '@orc/contracts';

export interface Notice {
  text: string;
  /** What else the report says. Empty when the text is all of it. */
  details: string;
}

const ABOUT_TASK = /\btask [\w-]+/i;
const TITLED = / Its title:$/;
const QUOTE = '> ';

/**
 * A report of the app is written for an agent: it names a task by its id and quotes the title on the
 * next line. People get one sentence with the title in it, and the rest on request.
 */
export const toNotice = (body: string, titles: ReadonlyMap<string, string>): Notice => {
  const [first = '', ...rest] = body.split('\n');
  if (TITLED.test(first) && rest[0]?.startsWith(QUOTE)) {
    const title = rest[0].slice(QUOTE.length);
    // As a function, because a title may contain signs that mean something in a replacement.
    return { text: first.replace(TITLED, '').replace(ABOUT_TASK, () => `"${title}"`), details: rest.slice(1).join('\n') };
  }
  if (first.startsWith(WENT_BACK)) return { text: first, details: rest.join('\n') };
  return { text: body.replace(new RegExp(ABOUT_TASK, 'gi'), found => {
    const title = titles.get(found.slice('task '.length));
    return title === undefined ? found : `"${title}"`;
  }), details: '' };
};
