import { DIRECT_ROLE, editorSchema, LEAD_ROLE, roleAddress, type Editor, type OpeningView, type ProjectView } from '@orc/contracts';
import type { Menu } from 'components/ui/Menu';
import { useOpenPreview } from 'hooks/useOpenPreview';
import { useOpening } from 'hooks/useOpening';
import type { TFunction } from 'i18next';
import { AppWindow, CodeXml, FolderOpen, Globe, SquareTerminal } from 'lucide-react';
import { useTranslation } from 'react-i18next';

const ICON = { size: 16, strokeWidth: 1.75, 'aria-hidden': true } as const;

type Look = Omit<Menu.Item, 'id' | 'onSelect'>;

/** Words below the label, and nobody can press it. */
const refused = (look: Look, reason: string): Look => ({ ...look, detail: reason, disabled: true });

const folderLook = (look: Look, opening: OpeningView | null, t: TFunction): Look => (opening?.hasFolder === false ? refused(look, t('open.problem.no_folder')) : look);

const pageLook = ({ page, pageProblem }: OpeningView, t: TFunction): Look | null => {
  const icon = <Globe {...ICON} />;
  if (page) return { label: t('open.page', { name: page.name }), detail: page.address, icon };
  return pageProblem && refused({ label: t('open.no_page'), icon }, t(`open.problem.${pageProblem}`));
};

const editorName = (editor: Editor, t: TFunction) => t(`open.editor.${editor}`);

/**
 * The entries of an "Open" menu, for a project or for the folder of one of its tasks. Those that need an answer of the
 * daemon come last, so that nothing moves under the pointer when it arrives. Empty where nothing can be opened.
 */
export const useOpenItems: (project: Pick<ProjectView, 'id' | 'mode'>, taskId?: string) => { items: Menu.Item[]; refresh: () => void } = (project, taskId) => {
  const { t } = useTranslation();
  const { isPossible, opening, loading, refresh, open } = useOpening(project.id, taskId);
  const openPreview = useOpenPreview();
  if (!isPossible) return { items: [], refresh };

  const page = opening && pageLook(opening, t);
  const items: (Menu.Item | null | false)[] = [
    { id: 'files', ...folderLook({ label: t('open.files'), icon: <FolderOpen {...ICON} /> }, opening, t), onSelect: () => open('files') },
    { id: 'terminal', ...folderLook({ label: t('open.terminal'), icon: <SquareTerminal {...ICON} /> }, opening, t), onSelect: () => open('terminal') },
    taskId === undefined && openPreview && {
      id: 'preview',
      label: t('open.preview'),
      detail: t('open.preview_detail'),
      icon: <AppWindow {...ICON} />,
      // What is marked there goes to whoever answers in the project's own chat.
      onSelect: () => openPreview(project.id, roleAddress(project.mode === 'direct' ? DIRECT_ROLE : LEAD_ROLE)),
    },
    page && { id: 'page', ...page, onSelect: () => open('page') },
    ...editorSchema.options
      .filter(editor => opening?.editors.includes(editor))
      .map(editor => ({ id: editor, ...folderLook({ label: editorName(editor, t), icon: <CodeXml {...ICON} /> }, opening, t), onSelect: () => open(editor) })),
    opening?.editors.length === 0 && { id: 'no-editor', ...refused({ label: t('open.no_editor'), icon: <CodeXml {...ICON} /> }, t('open.problem.no_editor')) },
    loading && opening === null && { id: 'looking', label: t('open.looking'), disabled: true },
  ];
  return { items: items.filter(item => !!item), refresh };
};
