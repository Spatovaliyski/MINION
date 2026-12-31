import classnames from 'classnames';
import type { ProjectGraph } from 'components/ProjectGraph';
import { OVER_MAP } from 'components/ProjectGraph/overlays';
import { IconButton } from 'components/ui/IconButton';
import { Expand, Maximize, Minus, Orbit, Pause, Play, Plus, Shrink, Tags } from 'lucide-react';
import type * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { useBrainPreferences } from '../../hooks/useBrainPreferences';
import cssClasses from './Controls.scss';

const ICON = { size: 18, strokeWidth: 1.75, 'aria-hidden': true } as const;

/** The two groups of buttons on the map: how it looks, and how to move around in it. */
export function Controls({ map, isBesidePanel, canMove, preferences, fullscreen }: Controls.Props) {
  const { t } = useTranslation();
  const { showLabels, drift, paused, change } = preferences;
  return (
    <>
      <div className={classnames(cssClasses.look, isBesidePanel && cssClasses['beside-panel'])} role="group" aria-label={t('brain.controls.look')} {...OVER_MAP}>
        <IconButton label={t('brain.controls.labels')} icon={<Tags {...ICON} />} aria-pressed={showLabels} onClick={() => change({ showLabels: !showLabels })} />
        {canMove && (
          <>
            <IconButton label={t('brain.controls.drift')} icon={<Orbit {...ICON} />} aria-pressed={drift} onClick={() => change({ drift: !drift })} />
            <IconButton
              label={t(paused ? 'brain.controls.resume' : 'brain.controls.pause')}
              icon={paused ? <Play {...ICON} /> : <Pause {...ICON} />}
              onClick={() => change({ paused: !paused })}
            />
          </>
        )}
      </div>
      <div className={classnames(cssClasses.move, isBesidePanel && cssClasses['beside-panel'])} role="group" aria-label={t('brain.controls.move')} {...OVER_MAP}>
        <IconButton label={t('brain.controls.zoom_out')} icon={<Minus {...ICON} />} onClick={() => map.current?.zoomOut()} />
        <IconButton label={t('brain.controls.fit')} icon={<Maximize {...ICON} />} onClick={() => map.current?.fit()} />
        <IconButton label={t('brain.controls.zoom_in')} icon={<Plus {...ICON} />} onClick={() => map.current?.zoomIn()} />
        {fullscreen.toggle && (
          <IconButton
            label={t(fullscreen.isFullscreen ? 'brain.controls.leave_fullscreen' : 'brain.controls.fullscreen')}
            icon={fullscreen.isFullscreen ? <Shrink {...ICON} /> : <Expand {...ICON} />}
            onClick={fullscreen.toggle}
          />
        )}
      </div>
    </>
  );
}

export namespace Controls {
  export interface Props {
    map: React.RefObject<ProjectGraph.Handle | null>;
    /** A panel lies over the right side. */
    isBesidePanel: boolean;
    /** False for the still picture and when the system asks for less motion: there is nothing to pause. */
    canMove: boolean;
    preferences: ReturnType<typeof useBrainPreferences>;
    fullscreen: { isFullscreen: boolean; toggle: (() => void) | null };
  }
}
