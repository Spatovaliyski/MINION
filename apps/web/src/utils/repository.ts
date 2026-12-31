/** The name Git itself would give the folder of a clone: the last part of the address. */
export const folderNameOf = (address: string): string => {
  const last = address.trim().replace(/[/\\]+$/, '').split(/[/\\:]/).at(-1) ?? '';
  return last.replace(/\.git$/i, '');
};
