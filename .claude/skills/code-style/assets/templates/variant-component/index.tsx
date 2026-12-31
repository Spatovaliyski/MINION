import * as React from 'react';
import { useTranslation } from '{{i18n}}';
import cssClasses from './__Name__.scss';

type VariantConfig = {
  title: string;
  description: string;
};

// <Why the table is shaped like this, e.g. why keys are spelled out rather
// than derived from the variant id.>
const VARIANTS: Record<__Name__.Variant, VariantConfig> = {
  first: {
    title: '__name-kebab__.first.title',
    description: '__name-kebab__.first.description',
  },
  second: {
    title: '__name-kebab__.second.title',
    description: '__name-kebab__.second.description',
  },
};

// Private: only __Name__ renders it.
function Body({ variant }: { variant: __Name__.Variant }) {
  const { t } = useTranslation();
  const { title, description } = VARIANTS[variant];

  return (
    <div className={cssClasses.body}>
      <div className={cssClasses.title}>{t(title)}</div>
      <div>{t(description)}</div>
    </div>
  );
}

/**
 * <What it decides and why it wraps instead of being called from inside the
 * consumer, if that matters.>
 */
export function __Name__({ variant }: __Name__.Props) {
  return <Body variant={variant} />;
}

export namespace __Name__ {
  export type Variant = 'first' | 'second';

  export interface Props {
    variant: Variant;
  }
}
