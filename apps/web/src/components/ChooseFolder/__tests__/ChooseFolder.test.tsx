import { fireEvent, screen } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { overview } from '../../../testing/fixtures';

const open = (local = true) => openApp('/projects/new', { 'GET /api/auth/me': { device: {}, local }, 'GET /api/overview': overview(), 'GET /api/clone': { clone: null, parent: 'C:/code' } });
const chooseFolder = vi.fn(async (_start?: string): Promise<string | null> => 'C:/code/shop');
const bridge = (more = {}) => vi.stubGlobal('minionDesktop', { onMark: () => () => {}, ...more });
const typed = () => (screen.getByLabelText('setup.folder') as HTMLInputElement).value;

afterEach(() => {
  vi.unstubAllGlobals();
  chooseFolder.mockClear();
});

describe('ChooseFolder', () => {
  it('should fill in the folder that was chosen, and leave it after a cancel', async () => {
    bridge({ chooseFolder });
    await open();
    const button = screen.getByRole('button', { name: 'setup.choose_folder' });

    fireEvent.click(button);
    await settle();
    expect(typed()).toBe('C:/code/shop');
    expect(chooseFolder).toHaveBeenLastCalledWith(undefined);

    chooseFolder.mockResolvedValueOnce(null);
    fireEvent.click(button);
    await settle();
    expect(typed()).toBe('C:/code/shop');
    expect(chooseFolder).toHaveBeenLastCalledWith('C:/code/shop');
  });

  it('should not be there in a browser, in an older app and away from the PC', async () => {
    const first = await open();
    expect(screen.queryByRole('button', { name: 'setup.choose_folder' })).toBeNull();
    first.unmount();

    bridge();
    const second = await open();
    expect(screen.queryByRole('button', { name: 'setup.choose_folder' })).toBeNull();
    second.unmount();

    bridge({ chooseFolder });
    await open(false);
    expect(screen.queryByRole('button', { name: 'setup.choose_folder' })).toBeNull();
  });
});
