import { LINK_ENABLED, type HandoverView, type Id, type MachineView } from '@orc/contracts';
import { useConnection, useLinkNews } from 'hooks/useLive';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { LinkService } from 'services/Link';

export interface Linked {
  /** All of them, also unlinked ones, whose names finished work still shows. */
  machines: readonly MachineView[];
  /** Projects that move between two computers: those that go on, and the latest one of each project. */
  handovers: readonly HandoverView[];
  /** Reads both again, such as after a change made here. */
  reload: () => Promise<void>;
}

const NONE: Linked = { machines: [], handovers: [], reload: async () => {} };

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
  const [lists, setLists] = React.useState<Pick<Linked, 'machines' | 'handovers'>>(NONE);
  const news = useLinkNews();
  const { catchUps } = useConnection();
  /** Only the latest read counts, whatever arrives last. */
  const latest = React.useRef(0);

  const reload = React.useCallback(async () => {
    const own = ++latest.current;
    const [state, handovers] = await Promise.allSettled([service.state(), service.handovers()]);
    if (own !== latest.current) return;
    setLists(last => ({
      machines: state.status === 'fulfilled' ? state.value.machines : last.machines,
      handovers: handovers.status === 'fulfilled' ? handovers.value : last.handovers,
    }));
  }, [service]);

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
  return <MachinesContext.Provider value={value}>{children}</MachinesContext.Provider>;
}

/** Nothing of it outside the provider and in a version without the feature. */
export const useMachines = (): Linked => React.useContext(MachinesContext);

/** What a computer is called here. One that isn't known, such as before the first answer, is "another computer". */
export const useMachineName = (): ((id: Id | null | undefined) => string) => {
  const { t } = useTranslation();
  const { machines } = useMachines();
  return id => machines.find(machine => machine.id === id)?.name ?? t('linked.another');
};
