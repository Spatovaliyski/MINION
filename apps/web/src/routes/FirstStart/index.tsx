import type { InstallableName, ProviderId } from '@orc/contracts';
import { AppMenu } from 'components/AppMenu';
import { BrandMark } from 'components/BrandMark';
import { ConnectionNotice } from 'components/ConnectionNotice';
import { DemoMark } from 'components/DemoMark';
import { Button } from 'components/ui/Button';
import { useDesktopMenu } from 'hooks/useDesktopMenu';
import { useEnvironment } from 'hooks/useEnvironment';
import { useOverview } from 'hooks/useLive';
import { useSetup } from 'hooks/useSetup';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { useStaffTeam } from 'routes/Team/hooks/useStaffTeam';
import { focusIfLost } from 'utils/focus';
import { originOf, paths, STARTED } from 'utils/paths';
import { AgentPicker } from './components/AgentPicker';
import { GitLine } from './components/GitLine';
import { InstallRow } from './components/InstallRow';
import { SignInRow } from './components/SignInRow';
import { useInstallQueue } from './hooks/useInstallQueue';
import cssClasses from './FirstStart.scss';

const AGENTS: readonly ProviderId[] = ['claude', 'codex'];
const NAMES_SHOWN = 3;

const isAgent = (name: InstallableName): name is ProviderId => name !== 'git';

/**
 * The first thing people see: which agents they want, then those are installed with whatever else is
 * missing, and at last they sign in. One page that changes, no steps to go through. A chat without an
 * agent leads here too, and gets its team its accounts on the way back.
 */
export function FirstStart() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { state } = useLocation();
  const { isLocal } = useEnvironment();
  const overview = useOverview();
  const accounts = overview?.accounts ?? [];
  const { setup, loading, refetch } = useSetup();
  const desktop = useDesktopMenu();
  const staffTeam = useStaffTeam();
  const [picked, setPicked] = React.useState<ReadonlySet<ProviderId>>(new Set());
  const [isSigningIn, setSigningIn] = React.useState(false);
  const [isLeaving, setLeaving] = React.useState(false);
  const headingRef = React.useRef<HTMLHeadingElement>(null);

  const leave = async () => {
    setLeaving(true);
    // The projects that were added before there was an account.
    if (accounts.length > 0) for (const project of overview?.projects ?? []) await staffTeam(project.id, accounts);
    await navigate(originOf(state) ?? paths.home, { replace: true, state: STARTED });
  };

  const queue = useInstallQueue(isLocal === true, {
    onInstalled: refetch,
    onDone: last => {
      // After a reload, the one that was going on is all that is known of what was picked.
      if (picked.size === 0 && !isAgent(last)) return void leave();
      if (isAgent(last)) setPicked(current => new Set([...current, last]));
      setSigningIn(true);
    },
  });

  const phase = isSigningIn ? 'sign_in' : queue.isActive ? 'installing' : 'pick';
  // What was pressed is gone with what the page showed before.
  React.useEffect(() => {
    if (phase !== 'pick') focusIfLost(headingRef.current);
  }, [phase]);

  const programs = setup?.programs ?? [];
  const lacks = (name: InstallableName) => programs.some(program => program.name === name && program.status !== 'ok');
  const chosen = AGENTS.filter(id => picked.has(id));
  const missing = chosen.filter(lacks);
  const git = programs.find(({ name }) => name === 'git');
  const needsGit = setup !== null && !setup.ready;
  // Only the owner can get it then.
  const isStuck = needsGit && !git?.offer;
  const shownWhileInstalling = AGENTS.filter(id => picked.has(id) || queue.install?.name === id);

  const go = () => {
    const names: InstallableName[] = [...(needsGit ? (['git'] as const) : []), ...missing];
    if (names.length > 0) return void queue.begin(names);
    if (chosen.length > 0) setSigningIn(true);
    else void leave();
  };

  const words = {
    pick: { title: t('firstStart.pick.title'), text: `${t('firstStart.pick.text')}\n${t('firstStart.pick.text_more')}` },
    installing: { title: t('firstStart.installing.title'), text: t(shownWhileInstalling.length > 0 ? 'firstStart.installing.text' : 'firstStart.installing.text_git') },
    sign_in: { title: t('firstStart.sign_in.title'), text: t(chosen.length > 1 ? 'firstStart.sign_in.text' : 'firstStart.sign_in.text_one') },
  }[phase];

  const pickNote = () => {
    if (isLocal === false) return t('firstStart.local_only');
    if (!setup) return t(loading ? 'firstStart.looking' : 'firstStart.look_failed');
    if (isStuck) return t('firstStart.git_first');
    if (chosen.length === 0) return t('firstStart.none');
    const names = chosen.map(id => t(`setup.program.${id}`));
    return names.length > NAMES_SHOWN ? `${names.slice(0, NAMES_SHOWN).join(', ')}…` : names.join(', ');
  };

  const isSignedIn = accounts.some(account => account.enabled && account.status === 'ready');

  const foot = () => {
    if (phase === 'sign_in') {
      return (
        <>
          <p className={cssClasses.note}>{t('firstStart.others_stay')}</p>
          {!isSignedIn && (
            <Button size="lg" kind="ghost" loading={isLeaving} onClick={() => void leave()}>
              {t('firstStart.later')}
            </Button>
          )}
          <Button size="lg" kind="primary" loading={isLeaving && isSignedIn} disabled={!isSignedIn} onClick={() => void leave()}>
            {t('firstStart.start')}
          </Button>
        </>
      );
    }
    if (phase === 'installing') {
      return (
        <>
          <p className={cssClasses.note} role="status">
            {queue.hasFailed && t('firstStart.failed')}
          </p>
          <Button size="lg" loading={queue.stopping} onClick={() => void queue.stop()}>
            {t(queue.hasFailed ? 'firstStart.back' : 'firstStart.stop')}
          </Button>
          {queue.hasFailed && (
            <Button size="lg" kind="primary" onClick={() => void queue.retry()}>
              {t('firstStart.try_again')}
            </Button>
          )}
        </>
      );
    }
    const isElsewhere = isLocal === false;
    const isSkipping = chosen.length === 0;
    return (
      <>
        <p className={cssClasses.note} role="status">
          {pickNote()}
        </p>
        {!loading && !isElsewhere && (!setup || isStuck) ? (
          <Button size="lg" onClick={refetch}>
            {t('setup.check_again')}
          </Button>
        ) : (
          <Button size="lg" kind={isSkipping ? 'secondary' : 'primary'} loading={isLeaving} disabled={!setup || (isLocal !== true && !isElsewhere)} onClick={isElsewhere ? () => void leave() : go}>
            {isSkipping ? t('firstStart.skip') : missing.length > 0 ? t('firstStart.install', { count: missing.length }) : t('firstStart.continue')}
          </Button>
        )}
      </>
    );
  };

  return (
    <div className={cssClasses.page}>
      <AppMenu isInCorner>{t('appMenu.label_short')}</AppMenu>
      <ConnectionNotice />
      <main className={cssClasses.scroll}>
        <div className={cssClasses.column}>
          <header className={cssClasses.heading}>
            <BrandMark size="xl" />
            <h1 ref={headingRef} tabIndex={-1}>
              {words.title}
            </h1>
            <p>{words.text}</p>
            <DemoMark />
          </header>
          <div className={cssClasses.body}>
            {(phase !== 'installing' || shownWhileInstalling.length > 0) && (
              // Keyed, so that what it shows next settles into place.
              <div key={phase} className={cssClasses.card}>
                {phase === 'pick' && (
                  <AgentPicker
                    agents={AGENTS}
                    programs={programs}
                    picked={picked}
                    disabled={isLocal !== true}
                    onToggle={id => setPicked(current => new Set(current.has(id) ? [...current].filter(other => other !== id) : [...current, id]))}
                  />
                )}
                {phase !== 'pick' && (
                  <ul className={cssClasses.rows}>
                    {phase === 'installing'
                      ? shownWhileInstalling.map(id => <InstallRow key={id} provider={id} install={queue.install} isWaiting={queue.waiting.includes(id)} />)
                      : chosen.map(id => <SignInRow key={id} provider={id} accounts={accounts} disabled={isLocal !== true} />)}
                  </ul>
                )}
              </div>
            )}
            <div className={cssClasses.foot}>{foot()}</div>
            {phase !== 'sign_in' && <GitLine setup={setup} install={queue.install} />}
          </div>
        </div>
        <div className={cssClasses.other}>
          {phase === 'pick' && desktop.isThere && (
            <Button kind="ghost" onClick={() => void desktop.act('connect')}>
              {t('firstStart.connect')}
            </Button>
          )}
        </div>
      </main>
    </div>
  );
}
