import { execFileSync, spawnSync } from 'node:child_process';

/**
 * Drives Mac apps from outside, as a person using assistive technology would: through System Events,
 * macOS's own accessibility tool. So the app needs no test hooks, and what's read here is what
 * VoiceOver reads.
 */
const HELPERS = `
const events = Application('System Events');
const read = (get) => { try { return String(get() ?? ''); } catch { return ''; } };
/** Everything in an app's windows, web page included. */
function contents(app) {
  const found = [];
  const visit = (el) => { found.push(el); let kids = []; try { kids = el.uiElements(); } catch {} kids.forEach(visit); };
  if (events.processes.whose({ name: app }).length) events.processes.byName(app).windows().forEach(visit);
  return found;
}
const words = (el) => [() => el.name(), () => el.title(), () => el.description(), () => el.value()].map(read);
`;

/** Run one script. If System Events itself fails, say why in the log, restart it and try once more. */
export function script(body: string): string {
  const attempt = () => execFileSync('osascript', ['-l', 'JavaScript', '-e', `${HELPERS}\n(() => { ${body} })()`], { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    return attempt();
  } catch (err) {
    console.log(`System Events: ${String((err as { stderr?: string }).stderr || err).trim()}`);
    spawnSync('killall', ['System Events']);
    return attempt();
  }
}

const q = JSON.stringify;

/** All the text an app shows in its windows. */
export const textOf = (app: string) => script(`return [...new Set(contents(${q(app)}).flatMap(words))].filter((t) => t && t !== 'missing value').join('\\n')`);

export const windowTitles = (app: string) => script(`return events.processes.whose({ name: ${q(app)} }).length ? events.processes.byName(${q(app)}).windows.name().join('\\n') : ''`);

/** Press a button or link by its words. Says "pressed", or what there was instead. */
export const press = (app: string, label: string) => script(`
  const all = contents(${q(app)}).filter((el) => ['AXButton', 'AXLink'].includes(read(() => el.role())));
  const target = all.find((el) => words(el).includes(${q(label)}));
  if (!target) return 'only: ' + all.flatMap(words).filter(Boolean).join(' | ');
  target.actions.byName('AXPress').perform();
  return 'pressed';`);

/** Type in a text box: the first, second… of the ordinary ones or of the passphrase ones. */
export const type = (app: string, kind: 'text' | 'passphrase', index: number, text: string) => script(`
  events.processes.byName(${q(app)}).frontmost = true;
  const boxes = contents(${q(app)}).filter((el) => read(() => el.role()) === 'AXTextField'
    && (read(() => el.subrole()) === 'AXSecureTextField') === ${kind === 'passphrase'});
  const box = boxes[${index}];
  if (!box) return 'only ' + boxes.length + ' boxes';
  box.focused = true;
  delay(0.3);
  events.keystroke(${q(text)});
  return 'typed';`);

export const chooseMenu = (app: string, menu: string, item: string) =>
  script(`events.processes.byName(${q(app)}).menuBars[0].menuBarItems.byName(${q(menu)}).menus[0].menuItems.byName(${q(item)}).click(); return 'chosen'`);

/** Panels attached to a window, such as Print and Save. */
export const sheets = (app: string) => Number(script(`const { windows } = events.processes.byName(${q(app)}); return windows.length ? windows[0].sheets.length : 0`));

export const pressKey = (key: 'return' | 'escape') => script(`events.keyCode(${key === 'return' ? 36 : 53})`);

/**
 * Answer a question of macOS's own, which it shows over whatever is open. If it's asking something
 * that includes `words`, press the button that starts with `button` and return the whole question.
 */
export const answerQuestion = (including: string, button: string) => script(`
  for (const app of ['UserNotificationCenter', 'SafariLaunchAgent']) {
    const all = contents(app);
    const said = all.flatMap(words).join('\\n');
    const target = said.includes(${q(including)}) && all.find((el) => read(() => el.role()) === 'AXButton' && words(el).some((w) => w.startsWith(${q(button)})));
    if (target) {
      target.actions.byName('AXPress').perform();
      return said;
    }
  }
  return '';`);
