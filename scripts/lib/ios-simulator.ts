/**
 * The parts of scripts/ios-simulator.ts that don't need a Mac, so unit tests can cover them.
 */

/** `xcrun simctl list devices available --json`, the parts used here. */
export interface SimctlDevices {
  devices: Record<string, { name: string; udid: string; state: string; isAvailable?: boolean }[]>;
}

export interface PickedDevice {
  name: string;
  udid: string;
  state: string;
  runtime: string;
}

/** "com.apple.CoreSimulator.SimRuntime.iOS-27-2" -> [27, 2]; other platforms -> null. */
export function iosRuntimeVersion(runtime: string): number[] | null {
  const match = /SimRuntime\.iOS-(\d+(?:-\d+)*)$/.exec(runtime);
  return match ? match[1].split('-').map(Number) : null;
}

function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

/**
 * An iPhone on the newest iOS runtime installed. A plain-size model is preferred (not Pro Max,
 * Plus, Air or SE) so the layout matches the commonest phone, but any iPhone will do. One that's
 * already booted wins, so a second run doesn't boot another.
 */
export function pickIphone(list: SimctlDevices): PickedDevice {
  const candidates: (PickedDevice & { version: number[] })[] = [];
  for (const [runtime, devices] of Object.entries(list.devices)) {
    const version = iosRuntimeVersion(runtime);
    if (!version) continue;
    for (const d of devices) {
      if (d.isAvailable === false || !d.name.startsWith('iPhone')) continue;
      candidates.push({ name: d.name, udid: d.udid, state: d.state, runtime, version });
    }
  }
  if (!candidates.length) throw new Error('No iPhone simulator is installed');
  const plain = (name: string) => !/\b(Pro Max|Plus|Air|SE|mini|e)\b/.test(name);
  candidates.sort((a, b) =>
    compareVersions(b.version, a.version)
    || Number(b.state === 'Booted') - Number(a.state === 'Booted')
    || Number(plain(b.name)) - Number(plain(a.name))
    || a.name.localeCompare(b.name));
  const { version: _version, ...picked } = candidates[0];
  return picked;
}

/**
 * Lines in the app's console that mean something went wrong: JavaScript errors and uncaught
 * exceptions the web view reports through Capacitor, and Capacitor's own failures.
 */
export function findConsoleProblems(output: string): string[] {
  return output
    .split(/\r?\n/)
    .filter((line) => /\[error\]|ERROR MESSAGE:|Unhandled Promise Rejection|⚡️\s+❌|Error loading app/i.test(line))
    .map((line) => line.trim());
}
