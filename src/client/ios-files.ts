import { Capacitor, registerPlugin } from '@capacitor/core';

/**
 * The iPhone app's web view (WKWebView) quietly ignores two things the desktop page relies on:
 * download links (`<a download>`: the CSV template, the skipped rows) and `window.print()` (the
 * Family guide). On iPhone both go to HeirFolder's own native plugin instead (KinfolioFiles in
 * mobile/ios/App/App/KinfolioFilesPlugin.swift): a download opens iOS's share sheet, where the
 * file can be saved to Files, sent by Mail or AirDropped, and printing opens iOS's print panel.
 *
 * Anywhere else (a browser, Android, the Windows app) this does nothing.
 */
export interface FilesBridge {
  share(options: { fileName: string; text: string }): Promise<void>;
  print(): Promise<void>;
}

/** Only on iPhone, and only when the app was built with the plugin. */
export function iosFilesBridge(): FilesBridge | null {
  if (Capacitor.getPlatform() !== 'ios' || !Capacitor.isPluginAvailable('KinfolioFiles')) return null;
  return registerPlugin<FilesBridge>('KinfolioFiles');
}

/** A safe file name: what the link asked for, or a fallback, never a path. */
export function downloadName(requested: string | null): string {
  const name = (requested ?? '').split(/[\\/]/).pop()?.trim() ?? '';
  return name || 'kinfolio.csv';
}

export function useIosFiles(bridge: FilesBridge | null = iosFilesBridge()): void {
  if (!bridge) return;

  document.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[download]') : null;
    if (!(link instanceof HTMLAnchorElement) || !link.href) return;
    event.preventDefault();
    void (async () => {
      try {
        const text = await (await fetch(link.href)).text();
        await bridge.share({ fileName: downloadName(link.getAttribute('download')), text });
      } catch (err) {
        console.error('HeirFolder: could not share the file', err);
      }
    })();
  }, true);

  window.print = () => {
    bridge.print().catch((err) => console.error('HeirFolder: could not print', err));
  };
}
