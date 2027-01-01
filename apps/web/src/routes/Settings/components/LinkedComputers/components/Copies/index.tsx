import type { MachineView, ProjectCopy } from '@orc/contracts';
import { Group } from 'components/Group';
import { Row } from 'components/Row';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { useAction } from 'hooks/useAction';
import { useToast } from 'hooks/useToast';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { LinkService } from 'services/Link';
import { formatDate, formatDateTime } from 'utils/dateFormat';
import { formatBytes } from 'utils/quantity';

/** What this computer keeps of the projects of others for its work, and a way to delete each at once. Nothing while it keeps none. */
export function Copies({ copies, machines, onDeleted }: Copies.Props) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { busy, run } = useAction();
  const [service] = React.useState(() => new LinkService());
  const [asked, setAsked] = React.useState<ProjectCopy | null>(null);
  const nameOf = (copy: ProjectCopy | null) => machines.find(({ id }) => id === copy?.machineId)?.name ?? t('linked.another');
  if (copies.length === 0 && asked === null) return null;

  const remove = async ({ machineId, projectId }: ProjectCopy) => {
    if (!(await run(() => service.deleteCopy(machineId, projectId), { busy: 'linked.copies.busy' }))) return;
    addToast({ kind: 'success', message: t('linked.copies.deleted') });
    setAsked(null);
    onDeleted();
  };

  return (
    <Group title={t('linked.copies.title')} description={t('linked.copies.hint')}>
      {copies.map(copy => (
        // Two main computers can have the same project.
        <Row
          key={`${copy.machineId}/${copy.projectId}`}
          label={copy.name}
          hint={t('linked.copies.facts', { name: nameOf(copy), size: formatBytes(copy.bytes), used: formatDateTime(copy.lastUsedAt), date: formatDate(copy.deletesAt) })}
        >
          <Button size="sm" kind="danger" aria-label={t('linked.copies.delete_name', { project: copy.name, name: nameOf(copy) })} onClick={() => setAsked(copy)}>
            {t('linked.copies.delete')}
          </Button>
        </Row>
      ))}
      <Dialog
        open={asked !== null}
        title={t('linked.copies.question', { project: asked?.name })}
        onClose={() => setAsked(null)}
        actions={
          <>
            <Button onClick={() => setAsked(null)}>{t('linked.cancel')}</Button>
            <Button kind="danger" loading={busy} onClick={() => asked && void remove(asked)}>
              {t('linked.copies.delete')}
            </Button>
          </>
        }
      >
        <p>{t('linked.copies.text', { name: nameOf(asked) })}</p>
      </Dialog>
    </Group>
  );
}

export namespace Copies {
  export interface Props {
    copies: readonly ProjectCopy[];
    /** For their names, also unlinked ones. */
    machines: readonly MachineView[];
    onDeleted: () => void;
  }
}
