import { LEAD_ROLE, newRole, TEAM_TEMPLATE, type Role, type RoleTemplate } from '@orc/contracts';
import { Group } from 'components/Group';
import { RoleLibrary } from 'components/RoleLibrary';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { IconButton } from 'components/ui/IconButton';
import { useOverview } from 'hooks/useLive';
import { useMediaQuery } from 'hooks/useMediaQuery';
import { Plus } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useParams } from 'react-router';
import type { ProjectData } from 'utils/liveViews';
import { FOCUS_COMPOSER, paths } from 'utils/paths';
import { ProjectPage } from './components/ProjectPage';
import { QuickAssign } from './components/QuickAssign';
import { RoleEditor } from './components/RoleEditor';
import { RoleRow } from './components/RoleRow';
import { Rules } from './components/Rules';
import { useTeamActions } from './hooks/useTeamActions';
import { showRules } from './showRules';
import { accountsOf, nameFor, sortRoles } from './team';
import cssClasses from './Team.scss';

// Keep in sync with $breakpoint-compact in styles/variables.scss.
const DESKTOP_QUERY = '(min-width: 960px)';

/** The role being edited: one of the project's, or a new one that isn't saved yet. */
type Draft = Omit<Role, 'projectId'>;

/** A role of the owner's own: it gets its name from its title when it is saved. */
const EMPTY_ROLE: RoleTemplate = { name: '', title: '', access: 'write', instructions: '' };

const fromTemplate = (template: RoleTemplate): Draft => ({ name: template.name, ...newRole(template), reportsTo: 'lead', contacts: [], active: true });

interface TeamProps {
  data: ProjectData;
  isCompact: boolean;
  /** Whether the choice of a new role is open. Its button is at the top of the page, outside this. */
  isAdding: boolean;
  onAdded: () => void;
}

function Team({ data, isCompact, isAdding, onAdded }: TeamProps) {
  const { t } = useTranslation();
  const accounts = useOverview()?.accounts ?? [];
  const isNewProject = (useLocation().state as { isNewProject?: boolean } | null)?.isNewProject === true;
  const { busy, saveRoles, deleteRole, saveRules } = useTeamActions(data.project.id);
  const [editing, setEditing] = React.useState<Draft | null>(null);
  const [deleting, setDeleting] = React.useState<Role | null>(null);
  const [isLibraryOpen, setIsLibraryOpen] = React.useState(false);
  const roles = sortRoles(data.roles);
  const names = roles.map(role => role.name);
  const blocked = roles.filter(role => accountsOf(role, accounts).length === 0).length;
  const missing = TEAM_TEMPLATE.filter(template => !names.includes(template.name));
  const isUsed = (name: string) => data.tasks.some(task => task.role === name);
  const saved = roles.find(role => role.name === editing?.name);

  return (
    <div className={cssClasses.sections}>
      <div className={cssClasses.roles}>
        {/* For a single role the button in its row is enough. */}
        {blocked > 1 && <QuickAssign roles={roles} accounts={accounts} busy={busy} onAssign={changes => void saveRoles(changes)} />}
        {isNewProject && blocked === 0 && roles.length > 0 && (
          <p className={cssClasses.ready} role="status">
            {t('team.ready')}{' '}
            <Link to={paths.lead(data.project.id)} state={FOCUS_COMPOSER}>
              {t('team.first_goal')}
            </Link>
          </p>
        )}

        <Group title={t('team.roles.title')} description={t(isCompact ? 'team.roles.tap' : 'team.roles.hint')}>
          {roles.map(role => (
            <RoleRow
              key={role.name}
              role={role}
              roles={roles}
              accounts={accounts}
              isCompact={isCompact}
              isUsed={isUsed(role.name)}
              onEdit={() => setEditing(role)}
              onDelete={() => setDeleting(role)}
            />
          ))}
        </Group>
      </div>

      <Rules data={data} isCompact={isCompact} busy={busy} onSave={saveRules} />

      {editing && (
        <RoleEditor
          key={editing.name}
          role={editing}
          roles={roles}
          accounts={accounts}
          busy={busy}
          isUsed={isUsed(editing.name)}
          onDelete={saved && saved.name !== LEAD_ROLE ? () => setDeleting(saved) : undefined}
          onClose={() => setEditing(null)}
          onSave={async role => {
            if (await saveRoles([{ name: editing.name || nameFor(role.title, names), role }])) setEditing(null);
          }}
        />
      )}
      <Dialog open={isAdding} title={t('team.add.label')} onClose={onAdded}>
        <div className={cssClasses.choices}>
          {[...missing, EMPTY_ROLE].map(template => (
            <Button
              key={template.name}
              onClick={() => {
                onAdded();
                setEditing(fromTemplate(template));
              }}
            >
              {template.name === '' ? t('team.add.empty') : template.title}
            </Button>
          ))}
          <Button
            onClick={() => {
              onAdded();
              setIsLibraryOpen(true);
            }}
          >
            {t('team.add.library')}
          </Button>
        </div>
      </Dialog>
      {isLibraryOpen && (
        <RoleLibrary
          taken={names}
          onPick={role => {
            setIsLibraryOpen(false);
            setEditing(fromTemplate(role));
          }}
          onClose={() => setIsLibraryOpen(false)}
        />
      )}
      <Dialog
        open={deleting !== null}
        title={t('team.delete.title', { name: deleting?.title })}
        onClose={() => setDeleting(null)}
        actions={
          <>
            <Button onClick={() => setDeleting(null)}>{t('team.cancel')}</Button>
            <Button
              kind="danger"
              loading={busy}
              onClick={async () => {
                if (!(await deleteRole(deleting!.name))) return;
                setDeleting(null);
                setEditing(null);
              }}
            >
              {t('team.delete.confirm')}
            </Button>
          </>
        }
      >
        <p>{t('team.delete.question')}</p>
      </Dialog>
    </div>
  );
}

function TeamOfProject() {
  const { t } = useTranslation();
  const isCompact = !useMediaQuery(DESKTOP_QUERY);
  const [isAdding, setIsAdding] = React.useState(false);
  const label = t('team.add.label');

  return (
    <ProjectPage
      title={t('team.title')}
      description={t('team.description')}
      actions={
        isCompact ? (
          <IconButton label={label} icon={<Plus size={20} strokeWidth={1.75} aria-hidden />} onClick={() => setIsAdding(true)} />
        ) : (
          <>
            {/* The rules are below the roles, out of sight on most screens. */}
            <Button kind="ghost" onClick={showRules}>
              {t('team.rules.title')}
            </Button>
            <Button kind="primary" icon={<Plus size={16} strokeWidth={1.75} aria-hidden />} onClick={() => setIsAdding(true)}>
              {label}
            </Button>
          </>
        )
      }
    >
      {data => <Team data={data} isCompact={isCompact} isAdding={isAdding} onAdded={() => setIsAdding(false)} />}
    </ProjectPage>
  );
}

/** Who works on a project, on which account, and what each is told. */
export function TeamPage() {
  const { projectId } = useParams<{ projectId: string }>();
  // A dialog that was open must not follow to another project.
  return <TeamOfProject key={projectId} />;
}
