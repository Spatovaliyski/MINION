import { APP_NAME, type LinkPairing, type MachineView, type Ms } from '@orc/contracts';
import classnames from 'classnames';
import { CopyButton } from 'components/CopyButton';
import { Group } from 'components/Group';
import { Button } from 'components/ui/Button';
import { Spinner } from 'components/ui/Spinner';
import { TextField } from 'components/ui/TextField';
import { useNow } from 'hooks/useNow';
import { useSystem } from 'hooks/useSystem';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { formatCountdown } from 'utils/dateFormat';
import { typedNumber } from 'utils/typedCode';
import shared from '../../../shared.scss';
import { useLinking } from '../../useLinking';
import { JoinForm } from '../JoinForm';
import cssClasses from './Linking.scss';

type Step<S extends LinkPairing['step']['state']> = Extract<LinkPairing['step'], { state: S }>;

const TICK_MS = 1000;
/** After these the code is still good, so the form comes back as it was. */
const CAN_RETRY: readonly Step<'failed'>['problem'][] = ['unreachable', 'wrong_code'];

const spaced = (number: string): string => `${number.slice(0, 3)} ${number.slice(3)}`;

/** Asks for the next step once the time is up: the daemon says that by itself, unless the computer slept. */
function TimeLeft({ expiresAt, onEnd }: { expiresAt: Ms; onEnd: () => Promise<void> }) {
  const { t } = useTranslation();
  const now = useNow(TICK_MS);
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const latest = React.useRef(onEnd);
  const isOver = seconds === 0;

  React.useEffect(() => {
    latest.current = onEnd;
  });
  React.useEffect(() => {
    if (isOver) void latest.current();
  }, [isOver]);

  return <p className={cssClasses.hint}>{t('linked.add.left', { time: formatCountdown(seconds) })}</p>;
}

function Waiting({ code, addresses }: Step<'waiting'>) {
  const { t } = useTranslation();
  return (
    <ol className={cssClasses.steps} aria-label={t('linked.add.waiting.steps')}>
      <li>{t('linked.add.waiting.open', { app: APP_NAME })}</li>
      <li>
        {t(addresses.length > 0 ? 'linked.add.waiting.enter' : 'linked.add.waiting.no_address')}
        {addresses.length > 0 && (
          <ul className={cssClasses.addresses}>
            {addresses.map(address => (
              <li key={address}>
                <code>{address}</code>
              </li>
            ))}
          </ul>
        )}
      </li>
      <li>
        {t('linked.add.waiting.code')}
        <div className={cssClasses.code}>
          <span>{code}</span>
          <CopyButton text={code} label={t('linked.add.waiting.copy')} />
        </div>
      </li>
    </ol>
  );
}

function NumberForm({ name, busy, onNumber, onReject }: { name: string; busy: boolean; onNumber: (number: string) => void; onReject: () => void }) {
  const { t } = useTranslation();
  const [text, setText] = React.useState('');
  const [isInvalid, setIsInvalid] = React.useState(false);
  return (
    <form
      className={cssClasses.form}
      onSubmit={event => {
        event.preventDefault();
        const number = typedNumber(text);
        setIsInvalid(number === null);
        if (number !== null) onNumber(number);
      }}
    >
      <p>{t('linked.add.compare.type', { name })}</p>
      <TextField
        label={t('linked.add.compare.label')}
        error={isInvalid ? t('linked.add.compare.invalid') : undefined}
        value={text}
        autoFocus
        autoComplete="off"
        inputMode="numeric"
        onChange={event => setText(event.target.value)}
      />
      <div className={cssClasses.buttons}>
        <Button type="submit" kind="primary" loading={busy}>
          {t('linked.add.compare.submit')}
        </Button>
        <Button disabled={busy} onClick={onReject}>
          {t('linked.add.compare.no_number', { name })}
        </Button>
      </div>
    </form>
  );
}

/** Links one more computer: a code on one of the two, the same number on both, and a yes on both. */
export function Linking({ machines }: Linking.Props) {
  const { t } = useTranslation();
  const isMac = useSystem()?.system === 'macos';
  const linking = useLinking();
  const { pairing, busy } = linking;
  const [isJoining, setIsJoining] = React.useState(false);
  /** Kept here, so that they are still there when a try has failed. In memory only. */
  const [address, setAddress] = React.useState('');
  const [code, setCode] = React.useState('');
  const ref = React.useRef<HTMLDivElement>(null);

  const step = pairing?.step ?? null;
  const shows = pairing?.side === 'shows' ? pairing.step : null;
  const types = pairing?.side === 'types' ? pairing.step : null;
  const problem = step?.state === 'failed' ? step.problem : null;
  const canRetry = problem !== null && CAN_RETRY.includes(problem);
  const isForm = isJoining && (pairing === null || canRetry);
  const isStart = !isForm && (step === null || step.state === 'paired' || step.state === 'failed');
  const pairedWith = step?.state === 'paired' ? machines.find(({ id }) => id === step.machineId)?.name : undefined;

  // A code that is used up is of no more use, and must not be there for the next time.
  const isUsed = step !== null && step.state !== 'connecting' && !canRetry;
  React.useEffect(() => {
    if (!isUsed) return;
    setCode('');
    setAddress('');
    setIsJoining(false);
  }, [isUsed]);

  // The button that was pressed goes with its step, and the keyboard must not start at the top of the page again.
  const place = isForm ? 'form' : isStart ? 'start' : `${pairing?.side} ${step?.state}`;
  const before = React.useRef(place);
  React.useEffect(() => {
    if (before.current === place) return;
    before.current = place;
    if (document.activeElement === document.body) ref.current?.focus({ preventScroll: true });
  }, [place]);

  const problemText = () => {
    if (step?.state !== 'failed') return null;
    if (step.problem === 'unreachable' && isMac) return `${t('linked.add.problem.unreachable')} ${t('linked.add.join.none_mac', { app: APP_NAME })}`;
    if (step.problem !== 'version') return t(`linked.add.problem.${step.problem}`);
    return step.versions ? t('linked.add.problem.version', step.versions) : t('linked.add.problem.version_plain');
  };
  const begin = (action: () => void) => {
    linking.dismiss();
    action();
  };
  const reject = (label: string) => (
    <Button disabled={busy} onClick={() => void linking.reject()}>
      {label}
    </Button>
  );
  const cancel = (
    <Button disabled={busy} onClick={() => void linking.cancel()}>
      {t('linked.add.cancel')}
    </Button>
  );

  return (
    <Group title={t(machines.length > 0 ? 'linked.add.more' : 'linked.add.title')} description={t('linked.add.intro', { app: APP_NAME })}>
      <div ref={ref} tabIndex={-1} role="group" aria-label={t('linked.add.title')} className={classnames(shared.block, cssClasses.place)}>
        {/* Announced, because these happen by themselves while the owner is at the computer to link. */}
        <div role="status" className={cssClasses.news}>
          {problem && <p className={cssClasses.problem}>{problemText()}</p>}
          {step?.state === 'connecting' && (
            <p className={cssClasses.connecting}>
              <Spinner size="sm" />
              {t('linked.add.connecting')}
            </p>
          )}
          {shows?.state === 'number' && <p>{t('linked.add.compare.show', { name: shows.name })}</p>}
          {shows?.state === 'confirm' && <p>{t('linked.add.confirm.here', { name: shows.name })}</p>}
          {types?.state === 'confirm' && <p>{t('linked.add.confirm.there', { name: types.name })}</p>}
          {step?.state === 'paired' && (
            <p className={cssClasses.paired}>
              {pairedWith === undefined ? t('linked.add.paired_plain') : `${t('linked.add.paired', { name: pairedWith })} ${t('linked.add.paired_next', { name: pairedWith })}`}
            </p>
          )}
        </div>

        {isStart && (
          <div className={cssClasses.buttons}>
            <Button loading={busy} onClick={() => begin(() => void linking.showCode())}>
              {t('linked.add.show')}
            </Button>
            <Button disabled={busy} onClick={() => begin(() => setIsJoining(true))}>
              {t('linked.add.enter')}
            </Button>
          </div>
        )}
        {isForm && (
          <JoinForm
            address={address}
            code={code}
            busy={busy}
            onAddress={setAddress}
            onCode={setCode}
            onSubmit={(toAddress, withCode) => void linking.join(toAddress, withCode)}
            onCancel={() => {
              linking.dismiss();
              setIsJoining(false);
              setCode('');
            }}
          />
        )}

        {step?.state === 'waiting' && (
          <>
            <Waiting {...step} />
            <TimeLeft expiresAt={step.expiresAt} onEnd={linking.reload} />
            {cancel}
          </>
        )}
        {step?.state === 'connecting' && cancel}
        {shows?.state === 'number' && (
          <>
            <p className={cssClasses.number}>{spaced(shows.number)}</p>
            <p className={cssClasses.hint}>{t('linked.add.compare.show_then')}</p>
            <TimeLeft expiresAt={shows.expiresAt} onEnd={linking.reload} />
            {reject(t('linked.add.compare.not_mine'))}
          </>
        )}
        {shows?.state === 'confirm' && (
          <>
            <TimeLeft expiresAt={shows.expiresAt} onEnd={linking.reload} />
            <div className={cssClasses.buttons}>
              <Button kind="primary" loading={busy} onClick={() => void linking.confirm()}>
                {t('linked.add.confirm.link')}
              </Button>
              {reject(t('linked.add.compare.not_mine'))}
            </div>
          </>
        )}
        {types?.state === 'number' && (
          <>
            <NumberForm name={types.name} busy={busy} onNumber={number => void linking.confirm(number)} onReject={() => void linking.reject()} />
            <TimeLeft expiresAt={types.expiresAt} onEnd={linking.reload} />
          </>
        )}
        {types?.state === 'confirm' && (
          <>
            <TimeLeft expiresAt={types.expiresAt} onEnd={linking.reload} />
            {cancel}
          </>
        )}
      </div>
    </Group>
  );
}

export namespace Linking {
  export interface Props {
    /** Those that are linked already, for the name of the new one. */
    machines: readonly MachineView[];
  }
}
