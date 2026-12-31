import { useEnvironment } from 'hooks/useEnvironment';
import * as React from 'react';
import { folderNameOf } from 'utils/repository';
import { useClone } from './useClone';

/** Windows puts quotes around a path that is copied from the Explorer. */
const withoutQuotes = (path: string) => path.trim().replace(/^"(.*)"$/, '$1');

/**
 * What the owner says about the project: a folder, or an address to clone. `onStale`: what was found
 * out about the folder counts no more. `onCloned` gets the folder of a clone that is there now.
 */
export const useProjectForm = ({ onStale, onCloned }: useProjectForm.Listeners) => {
  const { isLocal } = useEnvironment();
  const [folder, setFolder] = React.useState('');
  const [branch, setBranch] = React.useState('');
  const [name, setName] = React.useState('');
  const [address, setAddress] = React.useState('');
  /** These two are null until the owner changes them: until then one is suggested. */
  const [parent, setParent] = React.useState<string | null>(null);
  const [cloneName, setCloneName] = React.useState<string | null>(null);
  const [isCommitting, setCommitting] = React.useState(false);

  const changeFolder = (path: string) => {
    setFolder(path);
    setCommitting(false);
    onStale();
  };

  const cloning = useClone(isLocal === true, (cloned, wasSeen) => {
    changeFolder(cloned);
    setAddress('');
    setCloneName(null);
    // One that ended while nobody was here is only filled in: opening it now would be a surprise.
    if (wasSeen) onCloned(cloned);
  });

  // A clone that was found again, running or failed, comes back with what was asked for.
  const found = cloning.clone;
  React.useEffect(() => {
    if (!found) return;
    setAddress(found.address);
    setParent(found.parent);
    setCloneName(found.name === folderNameOf(found.address) ? null : found.name);
  }, [found?.id]);

  const shownParent = parent ?? cloning.suggestedParent;
  const shownName = cloneName ?? folderNameOf(address);

  return {
    folder,
    /** The folder as the PC gets it. */
    path: withoutQuotes(folder),
    changeFolder,
    branch,
    changeBranch: (next: string) => {
      setBranch(next);
      onStale();
    },
    name,
    setName,
    cloning,
    /** What the fields of a clone show. */
    cloneFields: { address, parent: shownParent, name: shownName },
    toClone: { address: address.trim(), parent: withoutQuotes(shownParent), name: shownName.trim() },
    changeClone: (patch: { address?: string; parent?: string; name?: string }) => {
      cloning.dismiss();
      if (patch.address !== undefined) setAddress(patch.address);
      if (patch.parent !== undefined) setParent(patch.parent);
      if (patch.name !== undefined) setCloneName(patch.name);
    },
    isCommitting,
    setCommitting,
  };
};

export namespace useProjectForm {
  export interface Listeners {
    onStale: () => void;
    onCloned: (folder: string) => void;
  }
}

export type ProjectForm = ReturnType<typeof useProjectForm>;
