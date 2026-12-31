import { useEnvironment } from 'hooks/useEnvironment';
import * as React from 'react';
import { folderNameOf } from 'utils/repository';
import { useClone } from './useClone';

/** Windows puts quotes around a path that is copied from the Explorer. */
const withoutQuotes = (path: string) => path.trim().replace(/^"(.*)"$/, '$1');

export type ProjectSource = 'folder' | 'clone';

/**
 * What the owner says about the project, kept by the page so that it stays while other steps are
 * shown. A clone goes on meanwhile. `onStale`: what was found out about the folder counts no more.
 */
export const useProjectForm = (onStale: () => void) => {
  const { isLocal } = useEnvironment();
  const [folder, setFolder] = React.useState('');
  const [branch, setBranch] = React.useState('');
  const [name, setName] = React.useState('');
  const [source, setSource] = React.useState<ProjectSource>('folder');
  const [address, setAddress] = React.useState('');
  const [parent, setParent] = React.useState('');
  /** Null until the owner changes it: until then it follows the address. */
  const [cloneName, setCloneName] = React.useState<string | null>(null);
  const [clonedInto, setClonedInto] = React.useState<string | null>(null);
  const [isCommitting, setCommitting] = React.useState(false);

  const changeFolder = (path: string) => {
    setFolder(path);
    setClonedInto(null);
    setCommitting(false);
    onStale();
  };

  const cloning = useClone(isLocal === true, cloned => {
    changeFolder(cloned);
    setClonedInto(cloned);
    setSource('folder');
  });

  // A clone that was found again, running or failed, comes back with what was asked for.
  const found = cloning.clone;
  React.useEffect(() => {
    if (!found) return;
    setSource('clone');
    setAddress(found.address);
    setParent(found.parent);
    setCloneName(found.name === folderNameOf(found.address) ? null : found.name);
  }, [found?.id]);

  const shownCloneName = cloneName ?? folderNameOf(address);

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
    // One that runs is shown, also when the page was opened again.
    isClone: source === 'clone' || cloning.isCloning,
    setSource: (next: ProjectSource) => {
      setSource(next);
      setCommitting(false);
    },
    cloning,
    /** What the fields of a clone show. */
    cloneFields: { address: address.trim(), parent, name: shownCloneName },
    toClone: { address: address.trim(), parent: withoutQuotes(parent), name: shownCloneName.trim() },
    changeClone: (patch: { address?: string; parent?: string; name?: string }) => {
      cloning.dismiss();
      if (patch.address !== undefined) setAddress(patch.address);
      if (patch.parent !== undefined) setParent(patch.parent);
      if (patch.name !== undefined) setCloneName(patch.name);
    },
    clonedInto,
    isCommitting,
    setCommitting,
  };
};

export type ProjectForm = ReturnType<typeof useProjectForm>;
