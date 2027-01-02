import classnames from 'classnames';
import { Dialog } from 'components/ui/Dialog';
import { IconButton } from 'components/ui/IconButton';
import { SegmentedControl } from 'components/ui/SegmentedControl';
import { useSidePanel, type SidePanelState } from 'hooks/useSidePanel';
import { ListChecks, Maximize2, Minimize2, X } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from './SidePanel.scss';

const ICON = { size: 14, strokeWidth: 1.75, 'aria-hidden': true } as const;
const BUTTON = { size: 16, strokeWidth: 1.75 } as const;

function Tabs({ panel: { places, shown, hasTask, open } }: { panel: SidePanelState }) {
  const { t } = useTranslation();
  const options = [...(hasTask ? [{ value: 'task' as const, label: t('sidePanel.task'), icon: <ListChecks {...ICON} /> }] : []), ...places.map(({ id, label, icon }) => ({ value: id, label, icon }))];
  // A single one needs no tab to choose it.
  if (options.length < 2) return <div className={cssClasses.tabs} />;
  return (
    <div className={cssClasses.tabs}>
      <SegmentedControl label={t('sidePanel.tabs')} options={options} value={shown ?? options[0]!.value} onChange={open} isFolding />
    </div>
  );
}

/**
 * What stands beside the page: a task with all about it, or one of the places of the layout, such as the
 * agents at work. A column where there is room for one, and otherwise a sheet over the page. Without a
 * layout around it, it is that sheet with a task alone.
 */
export function SidePanel({ open, title, onClose, onExited, actions, children }: SidePanel.Props) {
  const { t } = useTranslation();
  const panel = useSidePanel();
  const titleId = React.useId();
  const place = panel?.places.find(({ id }) => id === panel.shown);

  if (!panel?.isColumn) {
    return (
      <Dialog open={open} title={place?.label ?? title} placement="right-wide" onClose={onClose} onExited={onExited} actions={place ? undefined : actions}>
        {place?.isFull ? (
          <div className={cssClasses.sheet}>
            <Tabs panel={panel!} />
            {place.content}
          </div>
        ) : (
          <>
            {panel && <Tabs panel={panel} />}
            {place ? place.content : children}
          </>
        )}
      </Dialog>
    );
  }
  if (!open) return null;

  return (
    <section className={cssClasses.panel} aria-labelledby={titleId}>
      <div className={cssClasses.head}>
        <Tabs panel={panel} />
        <IconButton
          label={t(panel.isBig ? 'sidePanel.smaller' : 'sidePanel.bigger')}
          icon={panel.isBig ? <Minimize2 {...BUTTON} /> : <Maximize2 {...BUTTON} />}
          onClick={() => panel.setBig(!panel.isBig)}
        />
        <IconButton label={t('sidePanel.close')} icon={<X {...BUTTON} />} onClick={onClose} />
      </div>
      <div className={classnames(cssClasses.body, place?.isFull && cssClasses.full)}>
        {/* A place is named by its tab already. */}
        <h2 id={titleId} className={place ? cssClasses.unseen : cssClasses.title}>
          {place?.label ?? title}
        </h2>
        {place ? place.content : children}
      </div>
      {!place && actions && <div className={cssClasses.actions}>{actions}</div>}
    </section>
  );
}

export namespace SidePanel {
  /** All but the tabs is of the task, and gives way to a place that is chosen. */
  export type Props = Pick<Dialog.Props, 'open' | 'title' | 'onClose' | 'onExited' | 'actions' | 'children'>;
}
