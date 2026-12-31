import * as React from 'react';

/** The side bar around the reader: small it is a strip of icons, and `open` gives it its full width. */
export type SidebarSize = { isSmall: boolean; open: () => void };

export const SidebarContext = React.createContext<SidebarSize | null>(null);

/** Null where it has one size only, as in the drawer of a phone. */
export const useSidebar = (): SidebarSize | null => React.useContext(SidebarContext);
