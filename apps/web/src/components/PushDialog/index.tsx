import type { PushView } from '@orc/contracts';
import { PushCommits } from 'components/PushCommits';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import * as React from 'react';
import { useTranslation } from 'react-i18next';

/** Shows what goes online before it does. `push` must stay the same while it is open: what is confirmed is what was read. */
export function PushDialog({ push, isApproval = false, busy, onConfirm, onClose }: PushDialog.Props) {
  const { t } = useTranslation();
  // Kept after it was closed, so that it leaves the screen with its words.
  const [shown, setShown] = React.useState(push);
  if (push !== null && push !== shown) setShown(push);
  if (!shown?.remote) return null;
  const { remote, list } = shown;

  return (
    <Dialog
      open={push !== null}
      title={t('push.title', { name: remote.name })}
      onClose={onClose}
      onExited={() => setShown(null)}
      actions={
        <>
          <Button disabled={busy} onClick={onClose}>
            {t('push.cancel')}
          </Button>
          <Button kind={isApproval ? 'decision' : 'primary'} loading={busy} onClick={() => onConfirm(shown)}>
            {t(isApproval ? 'push.approve' : 'push.confirm')}
          </Button>
        </>
      }
    >
      <PushCommits list={list} remote={remote} intro={isApproval ? t('push.approve_note', { count: list.count, name: remote.name }) : undefined} />
    </Dialog>
  );
}

export namespace PushDialog {
  export interface Props {
    /** What was on screen when the owner asked for it. Null: closed. */
    push: PushView | null;
    /** The push follows a merge that is approved with it, so these are only the commits that wait already. */
    isApproval?: boolean;
    busy: boolean;
    onConfirm: (shown: PushView) => void;
    onClose: () => void;
  }
}
