// jsdom lays nothing out: every element is 0 high, and a virtual list then draws no rows.
// This gives rows a height and lets a test scroll.

export const ROW_HEIGHT = 100;
export const VIEW_HEIGHT = 400;

let viewHeight = VIEW_HEIGHT;
let observers: { callback: ResizeObserverCallback; elements: Set<Element> }[] = [];

const isScroller = (element: Element) => ['region', 'tree'].includes(element.getAttribute('role') ?? '');

/** Install in `beforeEach`; undo with `vi.restoreAllMocks()` and `vi.unstubAllGlobals()`. */
export const installLayout = () => {
  viewHeight = VIEW_HEIGHT;
  observers = [];
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return isScroller(this) ? viewHeight : ROW_HEIGHT;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(800);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
    return isScroller(this) ? viewHeight : ROW_HEIGHT;
  });
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
    const sizer = this.firstElementChild;
    return isScroller(this) && sizer instanceof HTMLElement ? Math.max(viewHeight, parseFloat(sizer.style.height) || 0) : ROW_HEIGHT;
  });
  // As a browser does: the position is limited to the content and reported in an event.
  Element.prototype.scrollTo = function (this: Element, options?: ScrollToOptions | number) {
    const top = typeof options === 'object' ? (options.top ?? 0) : 0;
    this.scrollTop = Math.max(0, Math.min(top, this.scrollHeight - this.clientHeight));
    queueMicrotask(() => this.dispatchEvent(new Event('scroll')));
  } as typeof Element.prototype.scrollTo;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private elements = new Set<Element>();
      constructor(callback: ResizeObserverCallback) {
        observers.push({ callback, elements: this.elements });
      }
      observe(element: Element) {
        this.elements.add(element);
      }
      unobserve(element: Element) {
        this.elements.delete(element);
      }
      disconnect() {
        this.elements.clear();
      }
    },
  );
};

/** What happens when a phone's keyboard opens, or something appears below the list. */
export const resizeView = (height: number) => {
  viewHeight = height;
  for (const { callback, elements } of observers) {
    for (const target of [...elements].filter(isScroller)) {
      const box = [{ blockSize: height, inlineSize: 800 }];
      callback([{ target, borderBoxSize: box, contentBoxSize: box } as unknown as ResizeObserverEntry], {} as ResizeObserver);
    }
  }
};
