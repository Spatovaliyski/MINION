import { APP_NAME, HOME_CERTIFICATE_PATH } from '@orc/contracts';
import { Button } from 'components/ui/Button';
import { TextField } from 'components/ui/TextField';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { typedCode } from 'utils/typedCode';
import cssClasses from './HomePairing.scss';

/** For a PC in the home network: first the certificate, then the code that is typed. */
export function HomePairing({ onCode }: HomePairing.Props) {
  const { t } = useTranslation();
  const [text, setText] = React.useState('');
  const [isInvalid, setIsInvalid] = React.useState(false);

  return (
    <>
      <h2 className={cssClasses.title}>{t('homeNetwork.pair.title')}</h2>
      <p>
        {t('homeNetwork.pair.trust', { app: APP_NAME })}{' '}
        <a href={HOME_CERTIFICATE_PATH} download>
          {t('homeNetwork.pair.download')}
        </a>
      </p>
      <form
        className={cssClasses.form}
        onSubmit={event => {
          event.preventDefault();
          const code = typedCode(text);
          setIsInvalid(!code);
          if (!code) return;
          setText('');
          onCode(code);
        }}
      >
        <TextField
          label={t('homeNetwork.pair.code')}
          hint={t('homeNetwork.pair.code_hint', { app: APP_NAME })}
          error={isInvalid ? t('homeNetwork.pair.code_invalid') : undefined}
          value={text}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          onChange={event => setText(event.target.value)}
        />
        <Button kind="primary" type="submit">
          {t('homeNetwork.pair.submit')}
        </Button>
      </form>
    </>
  );
}

export namespace HomePairing {
  export interface Props {
    /** Only ever gets a code that has the right shape. */
    onCode: (code: string) => void;
  }
}
