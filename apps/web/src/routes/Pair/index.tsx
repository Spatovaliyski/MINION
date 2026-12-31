import { APP_NAME, type ErrorCode } from '@orc/contracts';
import { AppMenu } from 'components/AppMenu';
import { BrandMark } from 'components/BrandMark';
import { Button } from 'components/ui/Button';
import { Card } from 'components/ui/Card';
import { Spinner } from 'components/ui/Spinner';
import { TextField } from 'components/ui/TextField';
import { useExchangeCode } from 'hooks/useExchangeCode';
import { useMediaQuery } from 'hooks/useMediaQuery';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { paths } from 'utils/paths';
import { isHomeAddress } from 'utils/typedCode';
import { HomePairing } from './components/HomePairing';
import { HomeScreen } from './components/HomeScreen';
import cssClasses from './Pair.scss';
import { phoneName } from './phoneName';

/** As long as the daemon accepts. */
const NAME_MAX = 60;

const MESSAGES: Partial<Record<ErrorCode, string>> = {
  expired: 'pair.expired',
  invalid: 'pair.expired',
  offline: 'pair.offline',
  too_many_requests: 'pair.too_many',
};

/** Over the home network the code is typed, and it comes from another page. */
const HOME_MESSAGES: Partial<Record<ErrorCode, string>> = {
  ...MESSAGES,
  expired: 'homeNetwork.pair.wrong',
  invalid: 'homeNetwork.pair.wrong',
  too_many_requests: 'homeNetwork.pair.too_many',
};

/** The code from `/pair#code=...`. In the fragment, so that it never reaches a server log. */
const codeIn = (hash: string): string | null => new URLSearchParams(hash.replace(/^#/, '')).get('code');

const codeInLink = (link: string): string | null => {
  try {
    return codeIn(new URL(link.trim()).hash);
  } catch {
    return null;
  }
};

/**
 * A home-screen app on an iPhone doesn't get the cookie of the browser that scanned the code,
 * and it can't be opened by scanning. So it takes the link as text.
 */
function PasteLink({ onCode }: { onCode: (code: string) => void }) {
  const { t } = useTranslation();
  const [link, setLink] = React.useState('');
  const [isInvalid, setInvalid] = React.useState(false);

  return (
    <form
      className={cssClasses.form}
      onSubmit={event => {
        event.preventDefault();
        const code = codeInLink(link);
        setInvalid(!code);
        if (!code) return;
        setLink('');
        onCode(code);
      }}
    >
      <TextField
        label={t('pair.link')}
        hint={t('pair.link_hint')}
        error={isInvalid ? t('pair.link_invalid') : undefined}
        value={link}
        autoComplete="off"
        onChange={event => setLink(event.target.value)}
      />
      <Button type="submit">{t('pair.link_use')}</Button>
    </form>
  );
}

/**
 * Where a pairing link leads: swaps its one-time code for this device's cookie. A phone is
 * asked for its name first, which can't be changed later. Also where a device without a cookie
 * ends up, to learn how to get a code.
 */
export function Pair() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { hash } = useLocation();
  const { exchanging, error, exchange } = useExchangeCode();
  const isStandalone = useMediaQuery('(display-mode: standalone)');
  const [suggested] = React.useState(() => phoneName(navigator.userAgent, navigator.maxTouchPoints));
  const [name, setName] = React.useState(suggested ?? '');
  // Kept in memory only, to retry while the PC is away.
  const [code, setCode] = React.useState<string | null>(null);
  const [sent, setSent] = React.useState<string | null>(null);
  // So that the code of a link is never sent twice by itself. Whoever types one again means it.
  const seen = React.useRef<string | null>(null);

  const pair = React.useCallback(
    async (value: string, as?: string) => {
      setSent(value);
      if (await exchange(value, as)) await navigate(paths.home, { replace: true });
    },
    [exchange, navigate],
  );

  const accept = React.useCallback(
    (next: string) => {
      setCode(next);
      if (suggested === null) void pair(next);
    },
    [suggested, pair],
  );

  // Follows the address, because a second link opened in the same tab changes only the fragment.
  React.useEffect(() => {
    const next = codeIn(hash);
    if (!next) return;
    const isNew = next !== seen.current;
    seen.current = next;
    // First of all, so the code is neither on screen nor in the history while it still works.
    void navigate(paths.pair, { replace: true });
    if (isNew) accept(next);
  }, [hash, navigate, accept]);

  const isHome = isHomeAddress(window.location);
  const messages = isHome ? HOME_MESSAGES : MESSAGES;
  // An answer about an earlier code says nothing about this one.
  const failure = code === sent ? error : null;
  const isNaming = suggested !== null && code !== null && (failure === null || failure === 'offline');

  return (
    <main className={cssClasses.page}>
      <AppMenu isInCorner>
        <BrandMark size="sm" />
      </AppMenu>
      <Card className={cssClasses.card}>
        <BrandMark size="lg" />
        <h1 className={cssClasses.title}>{t('pair.title')}</h1>
        {exchanging ? (
          <p className={cssClasses.working} role="status">
            <Spinner />
            {t('pair.working')}
          </p>
        ) : (
          <>
            {failure && (
              <p className={cssClasses.error} role="alert">
                {t(messages[failure] ?? 'pair.failed')}
              </p>
            )}
            {isNaming ? (
              <form
                className={cssClasses.form}
                onSubmit={event => {
                  event.preventDefault();
                  void pair(code, name.trim() || suggested);
                }}
              >
                <TextField
                  label={t('pair.name')}
                  hint={t('pair.name_hint')}
                  value={name}
                  maxLength={NAME_MAX}
                  autoComplete="off"
                  onChange={event => setName(event.target.value)}
                />
                <Button kind="primary" type="submit">
                  {t(failure ? 'pair.retry' : 'pair.submit')}
                </Button>
              </form>
            ) : (
              <>
                {failure === 'offline' && code && (
                  <Button kind="primary" onClick={() => void pair(code)}>
                    {t('pair.retry')}
                  </Button>
                )}
                {isHome ? (
                  <HomePairing onCode={accept} />
                ) : (
                  <>
                    <p>{t('pair.how_phone')}</p>
                    {suggested === null && <p>{t('pair.how_pc', { app: APP_NAME })}</p>}
                  </>
                )}
                {isStandalone && <PasteLink onCode={accept} />}
                <Link to={paths.home}>{t('pair.already_paired', { app: APP_NAME })}</Link>
              </>
            )}
            {suggested !== null && !isStandalone && <HomeScreen />}
          </>
        )}
      </Card>
    </main>
  );
}
