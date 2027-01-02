import { isOwnersRole, LEAD_ROLE, TASK_BRIEF_MAX_CHARS, THIS_COMPUTER, type Id, type ProjectView, type Role, type TaskKind, type TaskView } from '@orc/contracts';
import { ModelMenu } from 'components/ModelMenu';
import { PictureButton } from 'components/PictureButton';
import { PictureThumbnails } from 'components/PictureThumbnails';
import { PlaceSelect } from 'components/PlaceSelect';
import { ReviewSwitch } from 'components/ReviewSwitch';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { Select } from 'components/ui/Select';
import { TextArea } from 'components/ui/TextArea';
import { TextField } from 'components/ui/TextField';
import { useDraft } from 'hooks/useDraft';
import { useOverview } from 'hooks/useLive';
import { usePictures } from 'hooks/usePictures';
import { useTaskActions } from 'hooks/useTaskActions';
import { useToast } from 'hooks/useToast';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { autoEfforts, effortLabel } from 'utils/effort';
import { autoModels, splitModels, type AutoModel } from 'utils/models';
import { paths } from 'utils/paths';
import { attachedOf, isPreparing, shownPictures } from 'utils/pictures';
import { isOver } from 'utils/taskStatus';
import { titleFrom } from 'utils/taskTitle';
import cssClasses from './NewTask.scss';

// The limits of the createTask route.
const TITLE_MAX = 200;
const ACCEPTANCE_MAX = 8000;

const KINDS: readonly TaskKind[] = ['change', 'report'];
/** The role of the ready-made team that builds. The Designer comes before it, but a clear change is seldom for that one. */
const USUAL_ROLE = 'developer';

const isFilled = (text: string) => text.trim() !== '';

/** The role of the newest task, as long as the project has it. In a project without tasks, the one that builds. */
const firstChoice = (workers: readonly Role[], tasks: readonly TaskView[]): Role | undefined => {
  const newest = [...tasks].sort((a, b) => b.createdAt - a.createdAt).map(task => workers.find(role => role.name === task.role));
  return newest.find(role => role !== undefined) ?? workers.find(role => role.name === USUAL_ROLE) ?? workers[0];
};

/** Adds a task without the Manager. Only what to do has to be filled in. What was typed survives closing the dialog. */
export function NewTask({ project, roles, tasks, draftKey = `new-task:${project.id}`, onClose }: NewTask.Props) {
  const { id: projectId } = project;
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { busy, create } = useTaskActions();
  const accounts = useOverview()?.accounts ?? [];
  const formId = React.useId();
  const title = useDraft(`${draftKey}:title`);
  const brief = useDraft(`${draftKey}:brief`);
  const acceptance = useDraft(`${draftKey}:acceptance`);
  // Chosen for the owner when the form comes filled in. What they choose themselves isn't kept.
  const { text: filledRole } = useDraft(`${draftKey}:role`);
  const { pictures, add, remove, sent, target } = usePictures(draftKey, projectId);
  const workers = roles.filter(role => role.name !== LEAD_ROLE && role.active);
  const writers = workers.filter(role => role.access === 'write');
  const [kind, setKind] = React.useState<TaskKind>(writers.length > 0 && workers.find(({ name }) => name === filledRole)?.access !== 'read' ? 'change' : 'report');
  // Work that nobody may write could never be merged. Reading is enough for a report.
  const able = kind === 'report' ? workers : writers;
  const [pickedRole, setPickedRole] = React.useState(() => filledRole || (firstChoice(able, tasks)?.name ?? ''));
  const [dependsOn, setDependsOn] = React.useState<readonly Id[]>([]);
  // The team is live too: the chosen role can be gone while this is open.
  const role = able.find(row => row.name === pickedRole) ?? firstChoice(able, tasks);
  const { models, isShared } = autoModels(role?.bindings ?? [], accounts);
  const [pickedModel, setPickedModel] = React.useState('');
  // The list is live: one that is no longer offered counts as not chosen.
  const model = models.some(row => row.id === pickedModel) ? pickedModel : '';
  const levels = autoEfforts(role?.bindings ?? [], accounts, model || null);
  const [pickedEffort, setPickedEffort] = React.useState('');
  // As with the model.
  const effort = levels.some(({ id }) => id === pickedEffort) ? pickedEffort : '';
  const { latest, older } = splitModels(models);
  const toOption = ({ id, name, aliases }: AutoModel) => ({ value: id, label: isShared ? t('board.new.model_of', { model: name, accounts: aliases.join(', ') }) : name });
  const [pickedReview, setPickedReview] = React.useState<boolean | null>(null);
  const leadReviews = pickedReview ?? project.leadReviews;
  const isOwners = isOwnersRole(role);
  const [pickedPlace, setPickedPlace] = React.useState<Id | null>(null);
  // As with the model: a helper can go while this is open.
  const place = pickedPlace !== null && project.helpers && (pickedPlace === THIS_COMPUTER || project.helpers.some(({ machineId }) => machineId === pickedPlace)) ? pickedPlace : null;
  // Work that is merged holds nothing up, and a cancelled task would hold it up for ever. An accepted
  // report doesn't either, but it can still be passed on.
  const candidates = tasks.filter(task => !isOver(task) || task.state === 'accepted');
  const isWaitingForVideo = isPreparing(pictures);
  const isComplete = role !== undefined && isFilled(brief.text) && !isWaitingForVideo;

  const toggle = (id: Id, isOn: boolean) => setDependsOn(current => (isOn ? [...current, id] : current.filter(row => row !== id)));

  const submit = async (backlog?: true) => {
    if (!isComplete) return;
    // One that was merged or cancelled while this was open is no longer in the list.
    const open = dependsOn.filter(id => candidates.some(task => task.id === id));
    const created = await create(projectId, {
      title: title.text.trim() || titleFrom(brief.text),
      role: role.name,
      kind: kind === 'report' ? kind : undefined,
      brief: brief.text.trim(),
      acceptance: acceptance.text.trim() || t(`board.new.acceptance_none_${kind}`),
      dependsOn: open.length > 0 ? open : undefined,
      model: model || undefined,
      effort: effort || undefined,
      leadReviews: isOwners || leadReviews === project.leadReviews ? undefined : leadReviews,
      backlog,
      runsOn: place ?? undefined,
      ...attachedOf(pictures),
    });
    if (!created) return;
    for (const draft of [title, brief, acceptance]) draft.setDraft('');
    sent(pictures);
    addToast({ kind: 'success', message: t(backlog ? 'board.new.parked' : 'board.new.created') });
    onClose();
  };

  if (workers.length === 0) {
    return (
      <Dialog open title={t('board.new.title')} onClose={onClose}>
        <p className={cssClasses.hint}>
          {t('board.new.no_roles')} <Link to={paths.team(projectId)}>{t('board.new.to_team')}</Link>
        </p>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      title={t('board.new.title')}
      placement="right-wide"
      onClose={onClose}
      actions={
        <>
          <Button disabled={busy || !isComplete} onClick={() => void submit(true)}>
            {t('board.new.park')}
          </Button>
          <Button type="submit" form={formId} kind="primary" loading={busy} disabled={!isComplete}>
            {t('board.new.create')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        {...target}
        className={cssClasses.form}
        onSubmit={event => {
          event.preventDefault();
          void submit();
        }}
      >
        <p className={cssClasses.hint}>{t('board.new.hint')}</p>
        <TextArea
          label={t('board.new.brief')}
          hint={t('board.new.brief_hint')}
          placeholder={t('board.new.brief_placeholder')}
          rows={6}
          maxLength={TASK_BRIEF_MAX_CHARS}
          value={brief.text}
          onChange={event => brief.setDraft(event.target.value)}
          data-autofocus
        />
        <fieldset className={cssClasses.pictures}>
          <legend>{t('board.new.pictures')}</legend>
          <p className={cssClasses.hint}>{t('board.new.pictures_hint')}</p>
          <PictureThumbnails pictures={shownPictures(pictures)} onRemove={busy ? undefined : id => remove({ id })} />
          <p className={cssClasses.hint} role="status">
            {isWaitingForVideo && t('common.pictures.wait')}
          </p>
          <PictureButton onPick={add} labelled />
        </fieldset>
        <TextField
          label={t('board.new.name')}
          hint={t('board.new.name_hint')}
          maxLength={TITLE_MAX}
          value={title.text}
          onChange={event => title.setDraft(event.target.value)}
        />
        <Select
          label={t('board.new.kind')}
          hint={kind === 'report' ? t('board.new.kind_report_hint') : undefined}
          options={KINDS.map(value => ({ value, label: t(`board.new.kind_${value}`) }))}
          value={kind}
          onChange={event => setKind(event.target.value as TaskKind)}
        />
        <Select
          label={t('board.new.role')}
          hint={role === undefined ? t('board.new.only_reports') : role.bindings.length === 0 ? t('board.new.no_account') : undefined}
          options={able.map(row => ({ value: row.name, label: row.title }))}
          value={role?.name ?? ''}
          onChange={event => {
            setPickedRole(event.target.value);
            setPickedModel('');
            setPickedEffort('');
          }}
        />
        {models.length > 0 && (
          <ModelMenu
            label={t('board.new.model')}
            hint={model && role && role.bindings.length > 1 ? t('board.new.model_hint') : undefined}
            options={[
              { value: '', label: t('board.new.model_usual') },
              ...latest.map(toOption),
            ]}
            older={older.map(toOption)}
            value={model}
            onChange={setPickedModel}
          />
        )}
        {levels.length > 0 && (
          <Select
            label={t('board.new.effort')}
            hint={effort ? t('board.new.effort_hint') : undefined}
            options={[{ value: '', label: t('board.new.effort_usual') }, ...levels.map(level => ({ value: level.id, label: effortLabel(level, t), chosenLabel: level.name }))]}
            value={effort}
            onChange={event => setPickedEffort(event.target.value)}
          />
        )}
        <TextArea
          label={t('board.new.acceptance')}
          hint={t('board.new.acceptance_hint')}
          placeholder={t('board.new.acceptance_placeholder')}
          rows={3}
          maxLength={ACCEPTANCE_MAX}
          value={acceptance.text}
          onChange={event => acceptance.setDraft(event.target.value)}
        />
        <PlaceSelect project={project} value={place} onChange={setPickedPlace} />
        {/* What a role that reports to the owner hands in goes to them anyway. */}
        {!isOwners && <ReviewSwitch project={project} kind={kind} checked={leadReviews} saved={project.leadReviews} onChange={setPickedReview} />}
        {candidates.length > 0 && (
          <fieldset className={cssClasses.tasks}>
            <legend>{t('board.new.depends')}</legend>
            {candidates.map(task => (
              <label key={task.id} className={cssClasses.task}>
                <input type="checkbox" checked={dependsOn.includes(task.id)} onChange={event => toggle(task.id, event.target.checked)} />
                <span>{task.state === 'accepted' ? t('board.dependency_done', { title: task.title }) : task.title}</span>
              </label>
            ))}
          </fieldset>
        )}
      </form>
    </Dialog>
  );
}

export namespace NewTask {
  export interface Props {
    project: ProjectView;
    roles: readonly Role[];
    /** The project's tasks, for the ones this may wait for and the role that was used last. */
    tasks: readonly TaskView[];
    /** Where the text is kept until it is sent. Another one when the form comes filled in, see `useFilledTask`. */
    draftKey?: string | undefined;
    onClose: () => void;
  }
}
