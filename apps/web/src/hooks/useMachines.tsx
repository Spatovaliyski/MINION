import { LINK_ENABLED, LINK_LOAD_MS, type HandoverView, type Id, type MachineView } from '@orc/contracts';
import { useInterval } from 'hooks/useInterval';
import { useConnection, useLinkNews } from 'hooks/useLive';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { LinkService } from 'services/Link';

export interface Linked {
  /** The first answer is there, or it is clear that there is none. */
  isLoaded: boolean;
  /** All of them, also unlinked ones, whose names finished work still shows. */
  machines: readonly MachineView[];
  /** Projects that move between two computers: those that go on, and the latest one of each project. */
  handovers: readonly HandoverView[];
  /** Reads both again, such as after a change made here. */
  reload: () => Promise<void>;
}

/** What one says is this much older on the page at most, and it says something new only every LINK_LOAD_MS. */
const LOAD_POLL_MS = LINK_LOAD_MS / 2;

const WatchContext = React.createContext<() => () => void>(() => () => {});

const NONE: Linked = { isLoaded: true, machines: [], handovers: [], reload: async () => {} };

const MachinesContext = React.createContext<Linked>(NONE);

/**
 * The linked computers and the projects that move, read once for every page and again after each event about them.
 * Fails soft: what was read last stays, and the settings of linked computers say when nothing can be read. While
 * LINK_ENABLED is false it asks for nothing and there are none.
 */
export function MachinesProvider({ children }: MachinesProvider.Props) {
  return LINK_ENABLED ? <Loaded>{children}</Loaded> : children;
}

export namespace MachinesProvider {
  export interface Props {
    children?: React.ReactNode;
  }
}

function Loaded({ children }: MachinesProvider.Props) {
  const [service] = React.useState(() => new LinkService());
  const [lists, setLists] = React.useState<Omit<Linked, 'reload'>>({ isLoaded: false, machines: [], handovers: [] });
  const news = useLinkNews();
  const { catchUps, connection } = useConnection();
  /** How many on screen show how busy the computers are. No event says that, because events are stored. */
  const [watchers, setWatchers] = React.useState(0);
  /** Only the latest read counts, whatever arrives last. */
  const latest = React.useRef(0);

  const reload = React.useCallback(async () => {
    const own = ++latest.current;
    const [state, handovers] = await Promise.allSettled([service.state(), service.handovers()]);
    if (own !== latest.current) return;
    setLists(last => ({
      isLoaded: true,
      machines: state.status === 'fulfilled' ? state.value.machines : last.machines,
      handovers: handovers.status === 'fulfilled' ? handovers.value : last.handovers,
    }));
  }, [service]);

  const watch = React.useCallback(() => {
    setWatchers(count => count + 1);
    return () => setWatchers(count => count - 1);
  }, []);
  const lookAgain = React.useCallback(async () => {
    if (document.visibilityState === 'hidden') return;
    const own = latest.current;
    const state = await service.state().catch(() => null);
    if (state && own === latest.current) setLists(last => ({ ...last, machines: state.machines }));
  }, [service]);
  const isWatched = watchers > 0 && connection === 'online' && lists.machines.some(({ state }) => state === 'connected');
  useInterval(lookAgain, isWatched ? LOAD_POLL_MS : null);

  React.useEffect(() => {
    void reload();
  }, [reload, news, catchUps]);
  React.useEffect(
    () => () => {
      latest.current++;
    },
    [],
  );

  const value = React.useMemo(() => ({ ...lists, reload }), [lists, reload]);
  return (
    <WatchContext.Provider value={watch}>
      <MachinesContext.Provider value={value}>{children}</MachinesContext.Provider>
    </WatchContext.Provider>
  );
}

/** Nothing of it outside the provider and in a version without the feature. */
export const useMachines = (): Linked => React.useContext(MachinesContext);

/** The same, with how busy each computer is, renewed every few seconds while the caller is mounted. */
export const useLiveMachines = (): Linked => {
  const watch = React.useContext(WatchContext);
  React.useEffect(watch, [watch]);
  return useMachines();
};

/** What a computer is called here. One that isn't known, such as before the first answer, is "another computer". */
export const useMachineName = (): ((id: Id | null | undefined) => string) => {
  const { t } = useTranslation();
  const { machines } = useMachines();
  return id => machines.find(machine => machine.id === id)?.name ?? t('linked.another');
};
