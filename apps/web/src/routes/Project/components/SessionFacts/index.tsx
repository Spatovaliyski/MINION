import classnames from 'classnames';
import { Cpu, Folder, GitBranch, Monitor, Sparkles, type LucideIcon } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from './SessionFacts.scss';

/** More skills than this are only counted until the line is opened. */
const MAX_SHOWN_SKILLS = 2;

interface Fact {
  key: string;
  Icon: LucideIcon;
  /** Shown while the line is closed. */
  short: string;
  /** How many more there are than `short` names. */
  more?: number;
  /** Shown once it is open. */
  long: string;
  /** What it is, with all of it: for the pointer and for screen readers. */
  full: string;
}

/** The end of a path is what tells folders apart. */
const endOf = (path: string): string => {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.length > 1 ? `…/${parts.at(-1)}` : path;
};

/** MINION's branches start with the id of the task, which would leave no room for its title. */
const withoutId = (branch: string): string => branch.replace(/[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}-/, '…');

/** What the agent of this chat uses and where it works. A press shows all of it, because a phone can't hover. */
export function SessionFacts({ machine = null, setup, skills, branch, folder, className }: SessionFacts.Props) {
  const { t } = useTranslation();
  const [open, setOpen] = React.useState(false);
  const names = skills.join(', ');
  const facts: Fact[] = [
    ...(machine !== null ? [{ key: 'machine', Icon: Monitor, short: machine, long: machine, full: t('composer.facts.machine', { name: machine }) }] : []),
    ...(setup !== null ? [{ key: 'setup', Icon: Cpu, short: setup, long: setup, full: t('composer.facts.setup', { text: setup }) }] : []),
    ...(skills.length > 0
      ? [{ key: 'skills', Icon: Sparkles, short: skills.slice(0, MAX_SHOWN_SKILLS).join(', '), more: skills.length - MAX_SHOWN_SKILLS, long: names, full: t('composer.facts.skills', { names }) }]
      : []),
    ...(branch !== null ? [{ key: 'branch', Icon: GitBranch, short: withoutId(branch), long: branch, full: t('composer.facts.branch', { name: branch }) }] : []),
    ...(folder !== null ? [{ key: 'folder', Icon: Folder, short: endOf(folder), long: folder, full: t('composer.facts.folder', { path: folder }) }] : []),
  ];
  if (facts.length === 0) return null;

  return (
    <button
      type="button"
      className={classnames(cssClasses.facts, open && cssClasses.open, className)}
      aria-expanded={open}
      aria-label={facts.map(({ full }) => full).join('. ')}
      onClick={() => setOpen(!open)}
    >
      {facts.map(({ key, Icon, short, more = 0, long, full }) => (
        <span key={key} className={classnames(cssClasses.fact, key === 'branch' && cssClasses.branch, key === 'setup' && cssClasses.setup)} title={full}>
          <Icon size={14} strokeWidth={1.75} aria-hidden />
          <span className={cssClasses.value}>{open ? long : short}</span>
          {!open && more > 0 && <span>{t('composer.facts.more', { count: more })}</span>}
        </span>
      ))}
    </button>
  );
}

export namespace SessionFacts {
  export interface Props {
    /** The computer it runs on. Left out where there is only one. */
    machine?: string | null;
    /** Model and effort, ready to be read. Null when they are not known or shown elsewhere. */
    setup: string | null;
    /** In the order of their first use. */
    skills: readonly string[];
    /** Null when it isn't known, as with the folder. Then nothing is said about it. */
    branch: string | null;
    folder: string | null;
    className?: string;
  }
}
