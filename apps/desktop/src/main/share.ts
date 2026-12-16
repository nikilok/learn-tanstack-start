/**
 * Writes `text` to the clipboard, then confirms. Electron 44 made the clipboard write async, so
 * the title bar's "Copied" waits for it; a failed write (or a confirm into a closed window) is
 * logged, never confirmed and never thrown.
 */
export function copyThenConfirm(
  write: (text: string) => Promise<void>,
  text: string,
  confirm: () => void,
): Promise<void> {
  return Promise.resolve()
    .then(() => write(text))
    .then(confirm)
    .catch((err: unknown) => {
      console.error('[share]', err);
    });
}
