import { desktopBridge, desktopMenu } from 'utils/desktop';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('desktopBridge', () => {
  it('should be there only in the desktop app', () => {
    expect(desktopBridge()).toBeNull();
    const bridge = { openPreview: vi.fn(), onMark: vi.fn() };
    vi.stubGlobal('minionDesktop', bridge);
    expect(desktopBridge()).toBe(bridge);
  });
});

describe('desktopMenu', () => {
  it('should be there only in a desktop app that knows of it', () => {
    expect(desktopMenu()).toBeNull();
    vi.stubGlobal('minionDesktop', { openPreview: vi.fn(), onMark: vi.fn() });
    expect(desktopMenu()).toBeNull();

    const bridge = { openPreview: vi.fn(), onMark: vi.fn(), menu: vi.fn(), act: vi.fn() };
    vi.stubGlobal('minionDesktop', bridge);
    expect(desktopMenu()).toBe(bridge);
  });
});
