import { DEFAULT_HELPER_GATES, type MachineView, type ProjectHelper, type ProjectPlace, type ProjectView } from '@orc/contracts';
import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import { Group } from 'components/Group';
import { Row } from 'components/Row';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { Select } from 'components/ui/Select';
import { Skeleton } from 'components/ui/Skeleton';
import { Switch } from 'components/ui/Switch';
import { useLinkState } from 'hooks/useLinkState';
import { MonitorSmartphone } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { linkedMachines, offeredBy } from 'utils/machines';
import { paths } from 'utils/paths';
import type { useProjectConfig } from '../../hooks/useProjectFiles';
import cssClasses from '../shared.scss';
import own from './Helpers.scss';

const PLACES: readonly ProjectPlace[] = ['auto', 'here', 'helpers'];

/** What goes over and what comes back, or what ends, before either happens. `isStuck`: no task of the project could start after that. */
function Question({ change, isStuck, busy, onYes, onClose }: { change: { machine: MachineView; isOn: boolean } | null; isStuck: boolean; busy: boolean; onYes: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  const name = change?.machine.name ?? '';
  const key = `linked.project.${change?.isOn ? 'share' : 'stop'}`;
  return (
    <Dialog
      open={change !== null}
      title={t(`${key}.title`, { name })}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t('projectSettings.cancel')}</Button>
          <Button kind={change?.isOn ? 'primary' : 'danger'} loading={busy} onClick={onYes}>
            {t(`${key}.action`)}
          </Button>
        </>
      }
    >
      <div className={cssClasses.form}>
        {change?.isOn ? (
          <>
            <p>{t('linked.project.share.history', { name })}</p>
            <p>{t('linked.project.share.code')}</p>
            {change.machine.offer?.lendsToOthers && <p className={cssClasses.warn}>{t('linked.project.share.others', { name })}</p>}
          </>
        ) : (
          <>
            <p>{t('linked.project.stop.text', { name })}</p>
            <p>{t('linked.project.stop.tasks', { name })}</p>
            {isStuck && <p className={cssClasses.warn}>{t('linked.project.stop.last', { name })}</p>}
          </>
        )}
      </div>
    </Dialog>
  );
}

/** Which linked computers may work for the project, what they get, which of their checks count, and where its agents work. Each counts at once. */
export function Helpers({ titleId, project, config, isLocal, busy, onSave, onPlace }: Helpers.Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { link, error, reload } = useLinkState();
  const [asked, setAsked] = React.useState<{ machine: MachineView; isOn: boolean } | null>(null);
  const id = React.useId();

  const machines = linkedMachines(link?.machines ?? []);
  const helpers = project.helpers ?? [];
  const gates = (config.value?.config?.gates ?? []).map(({ name }) => name);
  const counted = gates.filter(gate => (project.helperGates ?? DEFAULT_HELPER_GATES).includes(gate));
  const isFixed = isLocal !== true || busy;
  const place = project.runsOn ?? 'auto';
  // Its tasks wait for computers that are gone, and this is the only way out.
  const isStuck = place === 'helpers' && helpers.length === 0;

  // What was never chosen stays so: it then follows what the app thinks is right.
  const save = (next: ProjectHelper[]) => onSave(next, project.helperGates ?? null);
  const isUsed = (machine: MachineView) => helpers.some(({ machineId }) => machineId === machine.id);

  return (
    <Group titleId={titleId} title={t('linked.project.title')} description={t('linked.project.intro')}>
      {!link && !error && <Skeleton shape="row" />}
      {error && (
        <Row label={<span role="alert">{t('linked.load_failed')}</span>}>
          <Button size="sm" onClick={() => void reload()}>
            {t('linked.again')}
          </Button>
        </Row>
      )}
      {link && machines.length === 0 && (
        <EmptyPlaceholder
          isRow
          icon={MonitorSmartphone}
          message={t('linked.project.none')}
          cta={{ message: t('linked.project.link_one'), action: () => navigate(paths.linkedSettings) }}
        />
      )}
      {machines.map(machine => {
        const { name } = machine;
        const helper = helpers.find(({ machineId }) => machineId === machine.id);
        return (
          <div key={machine.id} role="group" aria-label={name}>
            <Row
              label={name}
              htmlFor={`${id}-${machine.id}`}
              hintId={`${id}-${machine.id}-hint`}
              hint={
                <>
                  {machine.state !== 'connected' && `${t('linked.project.offline')} `}
                  {t(`linked.project.lends.${machine.offer ? offeredBy(machine) : 'unknown'}`, { name })}
                </>
              }
            >
              <Switch
                hideLabel
                id={`${id}-${machine.id}`}
                describedBy={`${id}-${machine.id}-hint`}
                label={t('linked.project.use', { name })}
                checked={helper !== undefined}
                disabled={isFixed}
                onChange={isOn => setAsked({ machine, isOn })}
              />
            </Row>
            {helper && (
              <Row
                label={t('linked.project.ignored', { name })}
                htmlFor={`${id}-${machine.id}-ignored`}
                hintId={`${id}-${machine.id}-ignored-hint`}
                hint={<span className={cssClasses.warn}>{t('linked.project.ignored_hint', { name })}</span>}
              >
                <Switch
                  hideLabel
                  id={`${id}-${machine.id}-ignored`}
                  describedBy={`${id}-${machine.id}-ignored-hint`}
                  label={t('linked.project.ignored', { name })}
                  checked={helper.sendIgnoredFiles}
                  disabled={isFixed}
                  onChange={sendIgnoredFiles => void save(helpers.map(other => (other.machineId === machine.id ? { ...other, sendIgnoredFiles } : other)))}
                />
              </Row>
            )}
          </div>
        );
      })}
      {machines.length > 0 && config.value && (
        <div className={own.checks}>
          <fieldset disabled={isFixed} aria-describedby={`${id}-gates`}>
            <legend>{t('linked.project.checks.title')}</legend>
            {gates.map(gate => (
              <label key={gate} className={cssClasses.file}>
                <input
                  type="checkbox"
                  checked={counted.includes(gate)}
                  onChange={event => void onSave([...helpers], gates.filter(other => (other === gate ? event.target.checked : counted.includes(other))))}
                />
                <span>{gate}</span>
              </label>
            ))}
          </fieldset>
          <p id={`${id}-gates`} className={own.hint}>
            {t(gates.length === 0 ? 'linked.project.checks.none' : 'linked.project.checks.hint')} {gates.length > 0 && !machines.some(isUsed) && t('linked.project.checks.unused')}
          </p>
        </div>
      )}
      {isLocal === false && <p className={cssClasses.text}>{t('projectSettings.only_pc')}</p>}
      {/* Below the note, because this one counts from every device: it gives no computer more than it had. */}
      {(helpers.length > 0 || isStuck) && (
        <>
          <Row label={t('linked.project.place.label')} hintId={`${id}-place`} hint={`${t(`linked.project.place.${place}_hint`)} ${t('linked.project.place.begun')}`}>
            <Select
              className={cssClasses.field}
              hideLabel
              label={t('linked.project.place.label')}
              aria-describedby={`${id}-place`}
              options={PLACES.map(value => ({ value, label: t(`linked.project.place.${value}`), disabled: value === 'helpers' && isStuck }))}
              value={place}
              disabled={busy}
              onChange={event => void onPlace(event.target.value as ProjectPlace)}
            />
          </Row>
          {isStuck && <p className={cssClasses.warning}>{t('linked.project.place.stuck')}</p>}
        </>
      )}
      <Question
        change={asked}
        isStuck={place === 'helpers' && helpers.every(({ machineId }) => machineId === asked?.machine.id)}
        busy={busy}
        onClose={() => setAsked(null)}
        onYes={async () => {
          if (!asked) return;
          const { machine, isOn } = asked;
          const others = helpers.filter(({ machineId }) => machineId !== machine.id);
          if (await save(isOn ? [...others, { machineId: machine.id, sendIgnoredFiles: false }] : others)) setAsked(null);
        }}
      />
    </Group>
  );
}

export namespace Helpers {
  export interface Props {
    titleId: string;
    project: ProjectView;
    /** For the names of the checks. */
    config: ReturnType<typeof useProjectConfig>;
    isLocal: boolean | null;
    busy: boolean;
    /** `gates` null: those that the app thinks are right. */
    onSave: (helpers: ProjectHelper[], gates: string[] | null) => Promise<boolean>;
    onPlace: (place: ProjectPlace) => Promise<boolean>;
  }
}
