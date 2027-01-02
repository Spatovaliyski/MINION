import { File, FileBraces, FileCode, FileCog, FileImage, FileTerminal, FileText } from 'lucide-react';
import { kindOf, type FileKind } from 'utils/fileTree';

const ICONS: Record<FileKind, typeof File> = { code: FileCode, data: FileBraces, text: FileText, image: FileImage, script: FileTerminal, settings: FileCog, other: File };

/** What kind of file it is, by its name. Only decoration: the name says the same. */
export function FileIcon({ path }: FileIcon.Props) {
  const Icon = ICONS[kindOf(path)];
  return <Icon size={14} strokeWidth={1.75} aria-hidden />;
}

export namespace FileIcon {
  export interface Props {
    path: string;
  }
}
