import type { ProjectScan } from '@orc/contracts';
import { useTranslation } from 'react-i18next';
import cssClasses from './ProjectFacts.scss';

const LANGUAGES: Record<string, string> = {
  typescript: 'TypeScript', javascript: 'JavaScript', csharp: 'C#', fsharp: 'F#', cpp: 'C and C++', css: 'CSS', scss: 'SCSS', php: 'PHP', sql: 'SQL', gdscript: 'GDScript', powershell: 'PowerShell',
};
const languageName = (language: string) => LANGUAGES[language] ?? language.charAt(0).toUpperCase() + language.slice(1);

/** What the scan found: the same that an agent would be told, with the words of the README as they are sent. */
export function ProjectFacts({ scan, branch }: ProjectFacts.Props) {
  const { t } = useTranslation();
  const more = scan.featureCount - scan.features.length;
  const parts = scan.features.join(', ');
  const rows = [
    [t('proposal.languages'), scan.languages.map(({ language, files }) => `${languageName(language)} (${files})`).join(', ')],
    [t('proposal.frameworks'), scan.frameworks.join(', ')],
    [t('proposal.has'), scan.traits.map(trait => t(`proposal.trait.${trait}`)).join(', ')],
    [t('proposal.parts'), more > 0 ? t('proposal.parts_more', { names: parts, count: more }) : parts],
    [t('proposal.intro'), scan.intro ?? ''],
  ] as const;

  return (
    <section className={cssClasses.facts} aria-label={t('proposal.facts')}>
      <h3>{t('proposal.facts')}</h3>
      <p>{t(`proposal.size.${scan.size}`, { count: scan.codeFiles })}</p>
      <p className={cssClasses.hint}>{t('proposal.committed', { branch })}</p>
      <dl>
        {rows
          .filter(([, value]) => value !== '')
          .map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
      </dl>
    </section>
  );
}

export namespace ProjectFacts {
  export interface Props {
    scan: ProjectScan;
    /** Whose last commit was looked at. */
    branch: string;
  }
}
