import type { ProjectView } from '@orc/contracts';
import { useRenameProject } from 'hooks/useRenameProject';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from '../../Sidebar.scss';

/** The name of a project as a field, where the name stands. Enter and leaving it save, Escape does not. */
export function RenameProject({ project, icon, onClose }: RenameProject.Props) {
  const { t } = useTranslation();
  const { busy, rename } = useRenameProject();
  const field = React.useRef<HTMLInputElement>(null);
  const [name, setName] = React.useState(project.name);

  React.useEffect(() => field.current?.select(), []);

  const save = async () => {
    // Enter saves, and the field loses the focus right after.
    if (busy) return;
    const wanted = name.trim();
    if (wanted === '' || wanted === project.name) return onClose();
    // What was typed stays when it was not saved.
    if (await rename(project.id, wanted)) onClose();
  };

  return (
    <div className={cssClasses.rename}>
      {icon}
      <input
        ref={field}
        autoFocus
        aria-label={t('sidebar.rename_field', { name: project.name })}
        maxLength={60}
        value={name}
        readOnly={busy}
        onChange={event => setName(event.target.value)}
        onBlur={() => void save()}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) void save();
          if (event.key !== 'Escape') return;
          // The drawer of a narrow window would close with it.
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
      />
    </div>
  );
}

export namespace RenameProject {
  export interface Props {
    project: Pick<ProjectView, 'id' | 'name'>;
    /** Before the field, as before the name. */
    icon: React.ReactNode;
    /** It was saved, or nothing is to be. */
    onClose: () => void;
  }
}
