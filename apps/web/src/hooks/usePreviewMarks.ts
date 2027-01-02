import { LEAD_ROLE, roleOf } from '@orc/contracts';
import { useDraftStore } from 'hooks/useDraft';
import { useToast } from 'hooks/useToast';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { desktopBridge } from 'utils/desktop';
import { FOCUS_COMPOSER, paths } from 'utils/paths';
import { addPictures, fileOf, PICTURE_LIMITS, readPicture } from 'utils/pictures';

/**
 * Takes what the owner marks in the desktop app's preview into the message box it was opened from,
 * and shows that box. Nothing is sent: the owner does that there, or takes it off again. Does
 * nothing in a browser. A mark that doesn't fit the box is refused, so the preview keeps it.
 */
export function usePreviewMarks() {
  const drafts = useDraftStore();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { addToast } = useToast();

  React.useEffect(
    () =>
      desktopBridge()?.onMark(async ({ projectId, to, text, picture }) => {
        const key = `${projectId}/${to}`;
        const read = await readPicture(fileOf(picture, 'image/png'));
        const { pictures, problems: [problem] } = addPictures(drafts.pictures(key), [read]);
        // Also for a refused mark: the box that has to be emptied is then on screen.
        void navigate(paths.role(projectId, roleOf(to) ?? LEAD_ROLE), { state: FOCUS_COMPOSER });
        if (problem) {
          addToast({ kind: 'error', message: t(`common.pictures.problem.${problem}`, PICTURE_LIMITS) });
          return false;
        }
        drafts.setPictures(key, pictures);
        drafts.setText(key, [drafts.text(key), text].filter(Boolean).join('\n\n'));
        return true;
      }),
    [drafts, navigate, t, addToast],
  );
}
