import { api, ApiError, isServerless } from '../api.js';
import { h, infoTip } from '../dom.js';
import type { SyncChoice, SyncStatus } from '../../shared/sync.js';
import type { Ctx } from '../main.js';

/**
 * The "Google Drive sync" part of Settings: connect a Google account, sync the open profile, see
 * how it stands, and settle a conflict. Hidden where sync isn't available.
 */
export function syncPanel(ctx: Ctx): HTMLElement {
  const panel = h('div', { className: 'panel', 'data-testid': 'drive-sync', hidden: true });
  api.syncStatus().then(
    (status) => {
      panel.hidden = false;
      fill(panel, ctx, status);
    },
    () => undefined, // 404: this build has no sync.
  );
  return panel;
}

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function fill(panel: HTMLElement, ctx: Ctx, status: SyncStatus): void {
  // The phone app runs with no server; the desktop app is "this computer".
  const here = isServerless() ? 'this phone' : 'this computer';
  const problem = h('p', { className: 'notice warning', role: 'alert', 'data-testid': 'sync-problem', hidden: true });
  const showProblem = (message: string) => {
    problem.textContent = message;
    problem.hidden = false;
  };

  /** A button that calls the API, then reloads Settings with a message (or shows what went wrong). */
  const action = (label: string, testId: string, run: () => Promise<string>, className = '') => {
    const button = h('button', { type: 'button', 'data-testid': testId, className }, label);
    button.addEventListener('click', async () => {
      for (const b of panel.querySelectorAll('button')) b.disabled = true;
      button.textContent = 'Working…';
      try {
        const flash = await run();
        if (flash) ctx.go('#/settings', flash);
      } catch (err) {
        showProblem(err instanceof ApiError ? err.message : "Couldn't reach Kinfolio.");
        for (const b of panel.querySelectorAll('button')) b.disabled = false;
        button.textContent = label;
      }
    });
    return button;
  };

  const { profile } = status;
  const heading = h('h2', {}, 'Google Drive sync ',
    infoTip('Google Drive sync', `Keeps this profile’s encrypted vault file in a Kinfolio folder in your Google Drive, so your ${isServerless() ? 'computer' : 'phone'} can open the same profile. Google only ever sees the encrypted file: your passphrases never leave ${here}.`));
  const parts: Node[] = [heading];

  if (status.connectError) parts.push(h('p', { className: 'notice warning', 'data-testid': 'sync-connect-error' }, status.connectError));

  if (!status.connected) {
    parts.push(
      h('p', { 'data-testid': 'sync-status' }, 'Not connected. Connect your Google account to keep this profile in your Google Drive.'),
      problem,
      h('div', { className: 'actions' },
        action('Connect Google Drive', 'sync-connect', async () => {
          const result = await api.connectDrive();
          // Desktop: Google's sign-in page, which sends the browser back to Settings when you're done.
          if ('url' in result) {
            location.assign(result.url);
            return '';
          }
          // Phone: Android's own sign-in has already happened.
          return result.account ? `Connected to Google Drive as ${result.account}.` : 'Connected to Google Drive.';
        }, 'primary')),
    );
    panel.replaceChildren(...parts);
    return;
  }

  parts.push(h('p', { className: 'muted', 'data-testid': 'sync-account' }, status.account ? `Connected as ${status.account}.` : 'Connected to Google Drive.'));
  const state = h('p', { 'data-testid': 'sync-status', 'data-state': profile.state }, profile.message);
  parts.push(profile.state === 'error' ? h('div', { className: 'notice warning' }, state) : state);
  if (profile.lastSyncedAt) parts.push(h('p', { className: 'muted', 'data-testid': 'sync-last' }, `Last synced ${when(profile.lastSyncedAt)}.`));
  parts.push(problem);

  if (profile.state === 'conflict') {
    const resolve = (choice: SyncChoice) => async () => {
      const result = await api.resolveSync(choice);
      if (result.signedOut) {
        ctx.signedOut('Kept the Google Drive copy. It is a different vault, so sign in with its passphrase.');
        return '';
      }
      if (choice === 'both' && result.added) return `Kept both. The Google Drive copy is now the profile ${result.added.name}.`;
      return choice === 'device' ? `Kept ${here}’s copy and saved it to Google Drive.` : 'Kept the Google Drive copy.';
    };
    parts.push(h('div', { className: 'notice warning sync-conflict', 'data-testid': 'sync-conflict' },
      h('p', {}, profile.driveModifiedTime ? `The Google Drive copy was changed ${when(profile.driveModifiedTime)}.` : 'The Google Drive copy was changed.'),
      h('p', {}, 'Nothing has been overwritten. Google Drive keeps earlier versions of the file, so whichever you choose, the other can still be found there.'),
      h('div', { className: 'actions' },
        action(`Keep ${here}’s copy`, 'sync-keep-device', resolve('device')),
        action('Keep the Google Drive copy', 'sync-keep-drive', resolve('drive')),
        action('Keep both', 'sync-keep-both', resolve('both'))),
    ));
  }

  const buttons: HTMLElement[] = [];
  if (profile.state === 'off') {
    buttons.push(action('Sync this profile', 'sync-start', async () => {
      const result = await api.startSync();
      return result.profile.state === 'conflict'
        ? 'Google Drive already has a different copy of this profile. Choose which to keep.'
        : `${ctx.session.profile.name} is now synced with Google Drive.`;
    }, 'primary'));
  } else {
    if (profile.state !== 'conflict') {
      buttons.push(action('Sync now', 'sync-now', async () => {
        const result = await api.syncNow();
        if (result.profile.state === 'synced') return 'Synced with Google Drive.';
        // Show the problem without leaving the page.
        throw new ApiError(200, result.profile.message);
      }));
    }
    buttons.push(action('Stop syncing this profile', 'sync-stop', async () => {
      await api.stopSync();
      return 'This profile is no longer synced. Its copy in Google Drive was left there.';
    }));
  }
  buttons.push(action('Disconnect Google Drive', 'sync-disconnect', async () => {
    await api.disconnectDrive();
    return `Disconnected from Google Drive. Your profiles are still on ${here}.`;
  }, 'link-button'));
  parts.push(h('div', { className: 'actions' }, ...buttons));
  panel.replaceChildren(...parts);
}
