import { useEffect } from 'react';

interface FileShortcuts {
  /** Null when there is nothing to save. */
  save: (() => void) | null;
  /** Null when the server keeps no list of drawings. */
  files: { open(): boolean; saveAs(): boolean } | null;
}

/** Ctrl+S, Ctrl+Shift+S and Ctrl+O on every step, as in AutoCAD. The browser's own page saving never opens. */
export function useFileShortcuts({ save, files }: FileShortcuts) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.defaultPrevented) return;
      const key = event.key.toLowerCase();
      if (key === 's') {
        event.preventDefault();
        if (event.shiftKey) files?.saveAs(); else save?.();
      } else if (key === 'o' && !event.shiftKey && files) {
        event.preventDefault();
        files.open();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save, files]);
}
