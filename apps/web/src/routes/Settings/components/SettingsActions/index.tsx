import * as React from 'react';
import { createPortal } from 'react-dom';
import cssClasses from './SettingsActions.scss';

/** Where the header of the settings takes buttons. Null where it takes none, such as on a phone. */
export const SettingsSlot = React.createContext<HTMLElement | null>(null);

/** The place in the header. `slotRef` hands it to whoever fills the context. */
export function SettingsHeaderSlot({ slotRef }: { slotRef: (element: HTMLDivElement | null) => void }) {
  return <div ref={slotRef} className={cssClasses.slot} />;
}

/**
 * What can be done with the whole of a section. The header belongs to the frame around all
 * sections, so the buttons are put there from here; without room in it they come first in the section.
 */
export function SettingsActions({ children }: SettingsActions.Props) {
  const slot = React.useContext(SettingsSlot);
  return slot ? createPortal(children, slot) : <div className={cssClasses.inline}>{children}</div>;
}

export namespace SettingsActions {
  export interface Props {
    children: React.ReactNode;
  }
}
