import classnames from 'classnames';
import * as React from 'react';
import { Link, useLocation, type To } from 'react-router';
import { placeInView } from './placeInView';
import cssClasses from './SectionLayout.scss';

const idOf = (to: To): string => (typeof to === 'string' ? (to.split('#')[1] ?? '') : (to.hash?.slice(1) ?? ''));

/**
 * The place that scrolling has brought into view. Null until something is scrolled, and again after
 * a jump was asked for, so that the chosen entry is marked at once.
 */
function useScrolledTo(ids: string, chosen: string, key: string, inside: React.RefObject<HTMLElement | null>): string | null {
  const [seen, setSeen] = React.useState<{ key: string; id: string } | null>(null);

  React.useEffect(() => {
    if (!ids) return;
    const names = ids.split(' ');
    const onScroll = ({ target }: Event) => {
      // Scroll events don't bubble, and only the one of what holds the page counts.
      const scroller = target instanceof Element ? target : document.documentElement;
      if (!inside.current || !scroller.contains(inside.current)) return;
      const places = names.flatMap(id => {
        const place = document.getElementById(id);
        return place ? [{ id, top: place.getBoundingClientRect().top }] : [];
      });
      const index = placeInView({
        tops: places.map(place => place.top),
        view: scroller.getBoundingClientRect(),
        // Within a pixel or two, as zoomed pages scroll by fractions.
        isAtEnd: scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2,
        chosen: places.findIndex(place => place.id === chosen),
      });
      const id = places[index]?.id;
      if (id) setSeen({ key, id });
    };
    document.addEventListener('scroll', onScroll, true);
    return () => document.removeEventListener('scroll', onScroll, true);
  }, [ids, chosen, key, inside]);

  return seen?.key === key ? seen.id : null;
}

/**
 * A ledger page with a list at the left to get around: to other pages, or with `isJump` to places on
 * this one, named by a hash. A place is an element with that id, such as the title of a `Group`, and
 * once the page is scrolled the one in view is marked in place of `isCurrent`.
 * Where there is no room beside the page the list lies above it, in one line.
 */
export function SectionLayout({ label, items, isJump = false, children }: SectionLayout.Props) {
  const { hash, key } = useLocation();
  const list = React.useRef<HTMLElement>(null);
  const content = React.useRef<HTMLDivElement>(null);
  const scrolledTo = useScrolledTo(isJump ? items.map(item => idOf(item.to)).join(' ') : '', hash.slice(1), key, content);
  const isMarked = (item: SectionLayout.Item) => (scrolledTo ? idOf(item.to) === scrolledTo : item.isCurrent);
  const marked = items.find(isMarked)?.label;

  // Where the list is one line that doesn't fit, the marked entry stays in it. Not scrollIntoView,
  // which would scroll the page too.
  React.useEffect(() => {
    const row = list.current;
    const entry = row?.querySelector('[aria-current]');
    if (!row || !entry) return;
    const box = row.getBoundingClientRect();
    const own = entry.getBoundingClientRect();
    if (own.left < box.left) row.scrollLeft -= box.left - own.left;
    else if (own.right > box.right) row.scrollLeft += own.right - box.right;
  }, [marked]);

  // The router doesn't scroll to an anchor by itself. `key` too, so that the same entry works again.
  React.useEffect(() => {
    if (!isJump || !hash) return;
    const place = document.getElementById(hash.slice(1));
    if (!place) return;
    place.scrollIntoView?.();
    // So that the keyboard carries on from there.
    place.tabIndex = -1;
    place.focus({ preventScroll: true });
  }, [isJump, hash, key]);

  return (
    <div className={cssClasses.container}>
      <div className={cssClasses.layout}>
        <nav ref={list} className={cssClasses.list} aria-label={label}>
          {items.map(item => (
            <Link
              key={item.label}
              to={item.to}
              replace={isJump}
              className={classnames(cssClasses.item, isMarked(item) && cssClasses.current)}
              aria-current={isMarked(item) ? (isJump ? 'location' : 'page') : undefined}
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <div ref={content} className={cssClasses.content}>
          {children}
        </div>
      </div>
    </div>
  );
}

export namespace SectionLayout {
  export interface Item {
    to: To;
    label: string;
    isCurrent: boolean;
  }
  export interface Props {
    /** Names the list for screen readers. */
    label: string;
    items: readonly Item[];
    /** The entries lead to places on this page, not to other pages. */
    isJump?: boolean;
    children?: React.ReactNode;
  }
}
