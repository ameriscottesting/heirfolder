import { h } from '../dom.js';
import { gettingStarted } from '../../shared/getting-started.js';
import type { Ctx } from '../main.js';

/**
 * "Getting started" on the owner's overview. It disappears by itself once every step is done.
 * The owner can also hide it sooner; that choice is remembered in this browser, per profile,
 * and Settings can bring it back.
 */

const hiddenKey = (profileId: string) => `kinfolio.gettingStarted.hidden.${profileId}`;

export function isChecklistHidden(profileId: string): boolean {
  try {
    return localStorage.getItem(hiddenKey(profileId)) === '1';
  } catch {
    return false;
  }
}

export function setChecklistHidden(profileId: string, hidden: boolean): void {
  try {
    if (hidden) localStorage.setItem(hiddenKey(profileId), '1');
    else localStorage.removeItem(hiddenKey(profileId));
  } catch {
    // Storage can be blocked (e.g. private windows). Hiding then lasts until the page reloads.
  }
}

export function gettingStartedPanel(ctx: Ctx): HTMLElement | null {
  const checklist = gettingStarted(ctx.vault);
  if (checklist.complete || isChecklistHidden(ctx.session.profile.id)) return null;
  const total = checklist.steps.length;

  const panel = h('section', { className: 'panel getting-started', 'aria-labelledby': 'getting-started-heading' },
    h('div', { className: 'getting-started-head' },
      h('div', {},
        h('h2', { id: 'getting-started-heading' }, 'Getting started'),
        h('p', { className: 'muted small', 'data-testid': 'checklist-progress' }, `${checklist.doneCount} of ${total} done`),
      ),
      h('button', {
        type: 'button',
        className: 'link-button',
        onclick: () => {
          setChecklistHidden(ctx.session.profile.id, true);
          panel.remove();
        },
      }, 'Hide checklist'),
    ),
    h('progress', { max: total, value: checklist.doneCount, 'aria-label': 'Getting started progress' }),
    h('ol', { className: 'checklist', 'aria-label': 'Getting started steps' },
      checklist.steps.map((step) =>
        h('li', { className: step.done ? 'done' : '', 'data-step': step.id },
          h('span', { className: 'check', 'aria-hidden': 'true' }, step.done ? '✓' : ''),
          h('div', {},
            step.done
              ? h('span', { className: 'step-label' }, step.label, h('span', { className: 'visually-hidden' }, ' (done)'))
              : h('a', { href: step.href, className: 'step-label' }, step.label),
            h('p', { className: 'muted small' }, step.why),
          ),
        ),
      ),
    ),
  );
  return panel;
}
