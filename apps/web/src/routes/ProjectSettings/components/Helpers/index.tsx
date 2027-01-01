import { DEFAULT_HELPER_GATES, type MachineView, type ProjectHelper, type ProjectView } from '@orc/contracts';
import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import { Group } from 'components/Group';
import { Row } from 'components/Row';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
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

/** What goes over and what comes back, or what ends, before either happens. */
function Question({ change, busy, onYes, onClose }: { change: { machine: MachineView; isOn: boolean } | null; busy: boolean; onYes: () => void; onClose: () => void }) {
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
          <p>{t('linked.project.stop.text', { name })}</p>
        )}
      </div>
    </Dialog>
  );
}

/** Which linked computers may work for the project, what they get, and which of their checks count. Each counts at once. */
export function Helpers({ titleId, project, config, isLocal, busy, onSave }: Helpers.Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { link, error, reload } = useLinkState();
  const [asked, setAsked] = React.useState<{ machine: MachineView; isOn: boolean } | null>(null);
  const id = React.useId();

  const isMain = (project.main?.state ?? 'here') === 'here';
  const machines = linkedMachines(link?.machines ?? []);
  const helpers = project.helpers ?? [];
  const gates = (config.value?.config?.gates ?? []).map(({ name }) => name);
  const counted = gates.filter(gate => (project.helperGates ?? DEFAULT_HELPER_GATES).includes(gate));
  const isFixed = isLocal !== true || busy;

  // What was never chosen stays so: it then follows what the app thinks is right.
  const save = (next: ProjectHelper[]) => onSave(next, project.helperGates ?? null);
  const isUsed = (machine: MachineView) => helpers.some(({ machineId }) => machineId === machine.id);

  return (
    <Group titleId={titleId} title={t('linked.project.title')} description={t('linked.project.intro')}>
      {!isMain && <p className={cssClasses.text}>{t('linked.project.not_main')}</p>}
      {isMain && !link && !error && <Skeleton shape="row" />}
      {isMain && error && (
        <Row label={<span role="alert">{t('linked.load_failed')}</span>}>
          <Button size="sm" onClick={() => void reload()}>
            {t('linked.again')}
          </Button>
        </Row>
      )}
      {isMain && link && machines.length === 0 && (
        <EmptyPlaceholder
          isRow
          icon={MonitorSmartphone}
          message={t('linked.project.none')}
          cta={{ message: t('linked.project.link_one'), action: () => navigate(paths.linkedSettings) }}
        />
      )}
      {isMain &&
        machines.map(machine => {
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
      {isMain && machines.length > 0 && config.value && (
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
      {isMain && isLocal === false && <p className={cssClasses.text}>{t('projectSettings.only_pc')}</p>}
      <Question
        change={asked}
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
  }
}
