import classnames from 'classnames';
import { IconButton } from 'components/ui/IconButton';
import { Check, ChevronRight, Ellipsis } from 'lucide-react';
import * as React from 'react';
import { besidePlace, isScrolledAway, popupPlace } from 'utils/popupPlace';
import cssClasses from './Menu.scss';

const itemsIn = (list: HTMLElement | null) => Array.from(list?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:enabled') ?? []);

/** What of the window a list may cover. The stylesheet knows what to keep clear of, such as the window controls of the desktop app. */
const roomOf = (list: HTMLElement) => {
  const { scrollMarginTop, scrollMarginRight, scrollMarginBottom, scrollMarginLeft } = getComputedStyle(list);
  return {
    top: parseFloat(scrollMarginTop) || 0,
    right: document.documentElement.clientWidth - (parseFloat(scrollMarginRight) || 0),
    bottom: window.innerHeight - (parseFloat(scrollMarginBottom) || 0),
    left: parseFloat(scrollMarginLeft) || 0,
  };
};

/** Its offset size, because its rectangle still moves while it arrives. */
const sizeOf = (list: HTMLElement) => ({ width: list.offsetWidth, height: list.offsetHeight });

/** The items in runs, a new one at each heading. */
const groupsOf = (items: readonly Menu.Item[]) =>
  items.reduce<Menu.Item[][]>((groups, item) => {
    const last = groups.at(-1);
    if (last && item.heading === undefined) last.push(item);
    else groups.push([item]);
    return groups;
  }, []);

/**
 * A button that opens a list of actions. Arrows, Home and End move, Escape closes.
 * The list is a popover in the browser's top layer, so nothing around it cuts it off or covers it,
 * and it opens to where the window has room. With `contextRef` it opens by a right click there too.
 * An item with `items` opens a second list beside it: on hover, a click, Enter or the right arrow.
 */
export function Menu({ label, items, note, trigger, align = 'end', buttonClassName, buttonProps, onOpen, contextRef }: Menu.Props) {
  const [openAt, setOpenAt] = React.useState<'first' | 'last' | null>(null);
  /** The item whose second list is open, and whether that list takes the focus. */
  const [inner, setInner] = React.useState<{ id: string; isEntered: boolean } | null>(null);
  const wrapper = React.useRef<HTMLDivElement>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  const noteId = React.useId();
  const list = React.useRef<HTMLDivElement>(null);
  const innerList = React.useRef<HTMLDivElement>(null);
  /** Where a right click opened it. Null when its button did. */
  const point = React.useRef<DOMRect | null>(null);
  const open = openAt !== null;
  const innerItem = open ? items.find(({ id }) => id === inner?.id) : undefined;
  const isInnerOpen = innerItem?.items !== undefined;

  const openOn = (at: 'first' | 'last', where: DOMRect | null = null) => {
    point.current = where;
    setInner(null);
    onOpen?.();
    setOpenAt(at);
  };

  const close = () => {
    setOpenAt(null);
    button.current?.focus();
  };

  const place = React.useCallback(() => {
    const popup = list.current;
    if (!popup || !button.current) return;
    const anchor = point.current ?? button.current.getBoundingClientRect();
    const { top, left, isAbove } = popupPlace(anchor, sizeOf(popup), roomOf(popup), point.current ? 'start' : align);
    popup.style.top = `${top}px`;
    popup.style.left = `${left}px`;
    popup.toggleAttribute('data-above', isAbove);

    const second = innerList.current;
    const row = popup.querySelector<HTMLElement>('[aria-expanded="true"]');
    if (!second || !row) return;
    const size = sizeOf(popup);
    const box = { top, left, right: left + size.width, bottom: top + size.height };
    // Its first item level with the row. From offsets too, because the first list can still be on its way.
    const level = top + row.offsetTop - popup.scrollTop - (itemsIn(second)[0]?.offsetTop ?? 0);
    const beside = besidePlace(level, box, sizeOf(second), roomOf(second));
    second.style.top = `${beside.top}px`;
    second.style.left = `${beside.left}px`;
  }, [align]);

  const onContextMenu = React.useEffectEvent((event: MouseEvent) => {
    event.preventDefault();
    openOn('first', new DOMRect(event.clientX, event.clientY, 0, 0));
    // Where it is open already, nothing else would move it.
    place();
  });
  React.useEffect(() => {
    const area = contextRef?.current;
    if (!area) return;
    const listener = (event: MouseEvent) => onContextMenu(event);
    area.addEventListener('contextmenu', listener);
    return () => area.removeEventListener('contextmenu', listener);
  }, [contextRef]);

  // Before the effect that focuses an item, which a hidden list would refuse.
  React.useLayoutEffect(() => {
    if (open) list.current?.showPopover?.();
  }, [open]);
  React.useLayoutEffect(() => {
    if (isInnerOpen) innerList.current?.showPopover?.();
  }, [isInnerOpen]);

  // On every render: other items change the list's size, and other rows move its button.
  React.useLayoutEffect(place);

  React.useEffect(() => {
    if (!open) return;
    const onScroll = ({ target }: Event) => {
      if (!(target instanceof Node) || !button.current || !target.contains(button.current)) return;
      // What was clicked moves away from under the list.
      if (point.current) setOpenAt(null);
      else if (target instanceof Element && isScrolledAway(button.current.getBoundingClientRect(), target.getBoundingClientRect())) setOpenAt(null);
      else place();
    };
    // Captured, because the scrolling of an element doesn't bubble.
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', place);
    };
  }, [open, place]);

  React.useEffect(() => {
    if (!openAt) return;
    itemsIn(list.current).at(openAt === 'first' ? 0 : -1)?.focus();
    const outside = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpenAt(null);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [openAt]);

  React.useEffect(() => {
    if (inner?.isEntered) itemsIn(innerList.current)[0]?.focus();
  }, [inner]);

  const leaveInner = () => {
    list.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus();
    setInner(null);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!open) {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      openOn(event.key === 'ArrowDown' ? 'first' : 'last');
      return;
    }
    // Tab leaves the menu from its button, so focus isn't dropped with the list.
    if (event.key === 'Tab') return close();

    const isInside = innerList.current?.contains(document.activeElement) ?? false;
    const all = itemsIn(isInside ? innerList.current : list.current);
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const isWayIn = event.key === 'ArrowRight' && !isInside && all[at]?.getAttribute('aria-haspopup') === 'menu';
    if (isWayIn || (isInside && (event.key === 'ArrowLeft' || event.key === 'Escape'))) {
      event.preventDefault();
      event.stopPropagation();
      if (isWayIn) all[at]?.click();
      else leaveInner();
      return;
    }
    const targets: Record<string, number> = { ArrowDown: (at + 1) % all.length, ArrowUp: at - 1, Home: 0, End: -1 };
    const target = targets[event.key];
    if (target === undefined && event.key !== 'Escape') return;
    // Stopped here so that Escape doesn't also close a dialog around the menu.
    event.preventDefault();
    event.stopPropagation();
    if (target === undefined) close();
    else all.at(target)?.focus();
  };

  const row = (item: Menu.Item) => {
    const chosenInside = item.items?.find(({ chosen }) => chosen);
    return (
      <button
        key={item.id}
        type="button"
        role={item.chosen !== undefined ? 'menuitemradio' : item.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
        aria-checked={item.chosen ?? item.checked}
        aria-haspopup={item.items && 'menu'}
        aria-expanded={item.items && item.id === innerItem?.id}
        aria-label={item.accessibleName}
        aria-describedby={item.describedBy}
        title={item.title}
        tabIndex={-1}
        className={classnames(cssClasses.item, item.detail !== undefined && cssClasses.explained, item.danger && cssClasses.danger, item.separated && cssClasses.separated)}
        disabled={item.disabled}
        // Not for a finger, which would open it here and press it right after.
        onPointerEnter={event => {
          if (item.items && event.pointerType === 'mouse' && item.id !== innerItem?.id) setInner({ id: item.id, isEntered: false });
        }}
        onClick={() => {
          if (item.items) return setInner({ id: item.id, isEntered: true });
          close();
          void item.onSelect?.();
        }}
      >
        {item.icon}
        {item.detail === undefined ? (
          item.label
        ) : (
          <span className={cssClasses.words}>
            <span className={classnames(cssClasses.name, item.isClamped && cssClasses.clamped)}>{item.label}</span>
            <span className={cssClasses.detail}>{item.detail}</span>
          </span>
        )}
        {item.chosen && <Check className={cssClasses.mark} size={16} strokeWidth={1.75} aria-hidden />}
        {item.items && (
          <span className={cssClasses.inside}>
            {chosenInside?.label}
            <ChevronRight size={14} strokeWidth={1.75} aria-hidden />
          </span>
        )}
      </button>
    );
  };

  const rows = (all: readonly Menu.Item[]) =>
    groupsOf(all).map(group => {
      const [first] = group;
      if (first?.heading === undefined) return group.map(row);
      return (
        <div key={first.id} role="group" aria-label={first.heading} className={cssClasses.group}>
          {/* The group has the name already, so a screen reader would hear it twice. */}
          <span className={cssClasses.heading} aria-hidden>
            {first.heading}
          </span>
          {group.map(row)}
        </div>
      );
    });

  return (
    <div ref={wrapper} className={cssClasses.wrapper} onKeyDown={onKeyDown}>
      <IconButton
        {...buttonProps}
        ref={button}
        label={label}
        icon={trigger ?? <Ellipsis size={16} strokeWidth={1.75} />}
        aria-haspopup="menu"
        aria-expanded={open}
        className={buttonClassName}
        onClick={() => (open ? setOpenAt(null) : openOn('first'))}
      />
      {open && (
        <div ref={list} popover="manual" role="menu" aria-label={label} aria-describedby={note ? noteId : undefined} className={cssClasses.list}>
          {rows(items)}
          {note && (
            <p id={noteId} className={cssClasses.note}>
              {note}
            </p>
          )}
        </div>
      )}
      {innerItem?.items && (
        <div ref={innerList} popover="manual" role="menu" aria-label={innerItem.label} className={classnames(cssClasses.list, cssClasses.second)}>
          {rows(innerItem.items)}
        </div>
      )}
    </div>
  );
}

export namespace Menu {
  export interface Item {
    id: string;
    label: string;
    /** Left out only where the item opens a second list. */
    onSelect?: () => void | Promise<void>;
    /** A second list that this opens beside it. It names the chosen one of them. */
    items?: readonly Item[];
    icon?: React.ReactNode;
    disabled?: boolean;
    danger?: boolean;
    /** Makes it a setting that is on or off. The icon has to show which. */
    checked?: boolean;
    /** Makes it one of several, of which one counts. The menu marks that one. */
    chosen?: boolean;
    /** A smaller line below the label that says what it does. */
    detail?: string;
    /** A line above it, where another kind of action begins. */
    separated?: boolean;
    /** Starts a group under these words, which holds the items up to the next heading. */
    heading?: string;
    /** Cuts a long label off after two lines. Only with a `detail`, and `title` should say all of it. */
    isClamped?: boolean;
    /** Shown on hover. */
    title?: string;
    /** What a screen reader calls it, where the label alone says too little. */
    accessibleName?: string;
    /** The id of what says more about it, such as the state its icon shows. */
    describedBy?: string;
  }
  export interface Props {
    /** Names the button and the list. */
    label: string;
    items: readonly Item[];
    /** Small words below the items about all of them. */
    note?: string;
    /** Icon on the button. Default: three dots. */
    trigger?: React.ReactNode;
    /** The edge of the button that the list is in line with, where the window has room. */
    align?: 'start' | 'end';
    /** For a button that shows more than an icon. */
    buttonClassName?: string;
    /** For a button that is a control of a form. */
    buttonProps?: Pick<IconButton.Props, 'id' | 'disabled' | 'aria-describedby'>;
    /** Called as the list opens, to read what its items depend on. */
    onOpen?: () => void;
    /** What it belongs to, such as its row. A right click there opens it at the pointer. */
    contextRef?: React.RefObject<HTMLElement | null>;
  }
}
