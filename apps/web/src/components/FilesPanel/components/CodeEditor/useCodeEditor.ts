import * as React from 'react';
import type { CodeEditor } from '.';

let loaded: typeof CodeEditor | null = null;

/**
 * The editor with the library behind it, a part of the program of its own. It is fetched as soon as somebody asks, and is there at once
 * from then on, which a lazy component never is: that one shows something else for a moment. Null until then.
 */
export const useCodeEditor = (): typeof CodeEditor | null => {
  const [Editor, setEditor] = React.useState(() => loaded);
  const [failed, setFailed] = React.useState<{ reason: unknown } | null>(null);
  React.useEffect(() => {
    if (loaded) return;
    import('.').then(
      module => {
        loaded = module.CodeEditor;
        setEditor(() => module.CodeEditor);
      },
      (reason: unknown) => setFailed({ reason }),
    );
  }, []);
  // For the page that says so, as with any other part that can't be loaded.
  if (failed) throw failed.reason;
  return Editor;
};
