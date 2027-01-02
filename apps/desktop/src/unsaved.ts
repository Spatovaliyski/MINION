import type { WebContents } from 'electron';

const ANSWER_MS = 1_000;

/** The page's own answer to being left, without leaving it. */
const QUESTION = `!window.dispatchEvent(new Event('beforeunload', { cancelable: true }))`;

/** Whether a page holds something that isn't saved, such as a file in the editor. A page that doesn't answer can't keep the app open. */
export const hasUnsaved = async (contents: Pick<WebContents, 'executeJavaScript'>): Promise<boolean> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const silence = new Promise<boolean>(resolve => {
    timer = setTimeout(resolve, ANSWER_MS, false);
  });
  try {
    return (await Promise.race([contents.executeJavaScript(QUESTION), silence])) === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
};
