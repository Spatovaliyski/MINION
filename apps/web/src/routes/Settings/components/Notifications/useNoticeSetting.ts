import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { NoticesService } from 'services/Notices';
import { paths } from 'utils/paths';

/**
 * Whether this device shows notifications. Turning it on shows one right away, so that the owner
 * sees that it works; `isFailed` says that the system didn't. A browser that turns out unable to
 * show one has the channel `none` from then on.
 */
export const useNoticeSetting: () => {
  channel: NoticesService.Channel;
  isOn: boolean;
  isBlocked: boolean;
  isFailed: boolean;
  busy: boolean;
  /** Call it from what the owner pressed: a browser asks only then. */
  set: (isOn: boolean) => Promise<void>;
} = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [service] = React.useState(() => new NoticesService());
  const [isOn, setOn] = React.useState(() => service.isOn());
  const [isFailed, setFailed] = React.useState(false);
  const [isUnable, setUnable] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const mounted = React.useRef(true);

  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const set = async (next: boolean) => {
    setBusy(true);
    setFailed(false);
    let isShown = true;
    let cannot = false;
    const isAllowed = !next || (await service.allow().catch(() => false));
    if (isAllowed) service.choose(next);
    if (next && isAllowed) {
      const test = { title: t('notices.test_title'), body: t('notices.test_body'), tag: 'test', to: paths.settings };
      isShown = await service.show(test, to => void navigate(to));
      // A browser only refuses where it has no way to show one, such as Chrome on a phone: no setting of
      // the device helps, and it is not left switched on.
      cannot = !isShown && service.channel() === 'browser';
      if (cannot) service.choose(false);
    }
    if (!mounted.current) return;
    setOn(service.isOn());
    setFailed(!isShown && !cannot);
    setUnable(cannot);
    setBusy(false);
  };

  return { channel: isUnable ? 'none' : service.channel(), isOn, isBlocked: service.isBlocked(), isFailed, busy, set };
};
