import cssClasses from './BrandMark.scss';

/**
 * The MINION mark: an open ring, a baton through the gap and a beat. Decorative, so
 * put the name beside it. Keep in sync with assets/mark.svg, the favicon.
 */
export function BrandMark({ size = 'md' }: BrandMark.Props) {
  return (
    <svg className={cssClasses[size]} viewBox="0 0 32 32" aria-hidden focusable="false">
      <rect width="32" height="32" rx="9" fill="#6048DC" />
      <path d="M17.3 8.2A8.2 8.2 0 1 0 24 15.2" fill="none" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" />
      <path d="M15.6 16.6 21.4 10.8" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" />
      <circle cx="24.7" cy="7.5" r="2.2" fill="#7CF0C4" />
    </svg>
  );
}

export namespace BrandMark {
  export interface Props {
    size?: 'sm' | 'md' | 'lg' | 'xl';
  }
}
