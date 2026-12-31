import * as React from 'react';

/** The workstation column of the layout around the reader. */
export type Workstation = { isOpen: boolean; open: () => void };

export const WorkstationContext = React.createContext<Workstation | null>(null);

/** Null outside the layout, where there is no column to open. */
export const useWorkstation = (): Workstation | null => React.useContext(WorkstationContext);
