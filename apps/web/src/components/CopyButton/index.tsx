import { IconButton } from 'components/ui/IconButton';
import { useToast } from 'hooks/useToast';
import { Check, Copy } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';

const CONFIRM_MS = 1500;

/** Copies a text and shows for a moment that it did. */
export function CopyButton({ text, label }: CopyButton.Props) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      // Missing outside HTTPS and localhost, and refusable by the browser.
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      addToast({ kind: 'error', message: t('session.copy_failed') });
    }
  };

  return (
    <IconButton
      label={copied ? t('session.copied') : label}
      icon={copied ? <Check size={16} strokeWidth={1.75} /> : <Copy size={16} strokeWidth={1.75} />}
      onClick={() => void copy()}
    />
  );
}

export namespace CopyButton {
  export interface Props {
    text: string;
    label: string;
  }
}
