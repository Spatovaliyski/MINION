import { installDesktop, installNotification } from '../../testing/notifications';
import { NoticesService } from '../Notices';

const NOTICE = { title: 'A task stopped', body: 'shop', tag: 'task:t1', to: '/projects/p1' };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('NoticesService', () => {
  it('should be on in the desktop app until the owner says no', async () => {
    const { notify } = installDesktop();
    const service = new NoticesService();

    expect([service.channel(), service.isOn()]).toEqual(['desktop', true]);
    expect(await service.show(NOTICE, () => {})).toBe(true);
    expect(notify).toHaveBeenCalledWith(NOTICE);
    service.choose(false);
    expect(new NoticesService().isOn()).toBe(false);
  });

  it('should be off in a browser until the owner says yes, and open the address when pressed', async () => {
    const { shown } = installNotification();
    // jsdom has none.
    vi.spyOn(window, 'focus').mockImplementation(() => {});
    const service = new NoticesService();
    const open = vi.fn();
    expect(service.isOn()).toBe(false);

    service.choose(true);
    await service.show(NOTICE, open);
    shown[0]!.onclick!();

    expect(service.isOn()).toBe(true);
    expect(shown[0]).toMatchObject({ title: 'A task stopped', options: { body: 'shop', tag: 'task:t1' } });
    expect(open).toHaveBeenCalledWith('/projects/p1');
  });

  it('should say so where a browser has notifications but cannot show one', async () => {
    installNotification({ isBroken: true });

    expect(await new NoticesService().show(NOTICE, () => {})).toBe(false);
  });

  it('should have no channel in a browser without notifications', () => {
    vi.stubGlobal('Notification', undefined);

    expect(new NoticesService().channel()).toBe('none');
  });
});
