import * as React from 'react';
import { useTranslation } from 'react-i18next';
import ReactMarkdown, { type Components, type Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import cssClasses from './Markdown.scss';

const isWebLink = (href: string | undefined): href is string => /^(https?:|mailto:)/i.test(href ?? '');

/** A wide table scrolls in its own box, which the keyboard can reach, instead of widening the message. */
function Table({ children }: { children?: React.ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className={cssClasses.table} role="group" aria-label={t('common.table')} tabIndex={0}>
      <table>{children}</table>
    </div>
  );
}

/** A task list's box is not something to tick here, so it is a mark with words. */
function TaskMark({ checked }: { checked?: boolean }) {
  const { t } = useTranslation();
  return (
    <span className={cssClasses.mark} role="img" aria-label={t(checked ? 'common.task_done' : 'common.task_open')}>
      {checked ? '☑' : '☐'}
    </span>
  );
}

// A single tilde is what agents write for "about".
const PLUGINS: Options['remarkPlugins'] = [[remarkGfm, { singleTilde: false }]];

const COMPONENTS: Components = {
  table: ({ children }) => <Table>{children}</Table>,
  input: ({ checked }) => <TaskMark checked={checked} />,
  // Agents link to files such as src/app.ts. Inside this app such a link leads nowhere.
  a: ({ href, children }) =>
    isWebLink(href) ? (
      <a href={href} title={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  // Never loaded: the address of an image can carry text from the project to a stranger.
  img: ({ src, alt }) =>
    typeof src === 'string' && isWebLink(src) ? (
      <a href={src} title={src} target="_blank" rel="noopener noreferrer">
        {alt || src}
      </a>
    ) : (
      <span>{alt}</span>
    ),
  // The page has its own h1 and h2.
  h1: ({ children }) => <h3>{children}</h3>,
  h2: ({ children }) => <h3>{children}</h3>,
  h3: ({ children }) => <h4>{children}</h4>,
  h4: ({ children }) => <h5>{children}</h5>,
};

/** Text an agent wrote, with its formatting. HTML in it is shown as text, and nothing is loaded from the web. */
export const Markdown = React.memo(function Markdown({ text }: Markdown.Props) {
  return (
    <div className={cssClasses.text}>
      <ReactMarkdown remarkPlugins={PLUGINS} components={COMPONENTS}>{text}</ReactMarkdown>
    </div>
  );
});

export namespace Markdown {
  export interface Props {
    text: string;
  }
}
