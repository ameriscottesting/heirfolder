/** Helpers for building the Mac app (scripts/build-mac.ts) that don't need a Mac to test. */

/** The oldest macOS the app runs on. */
export const MIN_MACOS = '12.0';
/** Never change it: it's how macOS knows a new version is the same app. */
export const BUNDLE_ID = 'io.github.ameriscottesting.heirfolder';

const escapeXml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The app's Info.plist. `version` is like "1.2.3", or "0.0.0-dev" for a build that isn't a release. */
export function infoPlist(version: string): string {
  const strings: Record<string, string> = {
    CFBundleDevelopmentRegion: 'en',
    CFBundleExecutable: 'HeirFolder',
    CFBundleIconFile: 'heirfolder',
    CFBundleIdentifier: BUNDLE_ID,
    CFBundleInfoDictionaryVersion: '6.0',
    CFBundleName: 'HeirFolder',
    CFBundlePackageType: 'APPL',
    CFBundleShortVersionString: version,
    CFBundleVersion: version.replace(/-.*/, ''), // digits and dots only
    LSApplicationCategoryType: 'public.app-category.finance',
    LSMinimumSystemVersion: MIN_MACOS,
    // macOS's print panel looks for printers on the network, so macOS asks the person to allow that.
    // Without a reason, the question sounds as if HeirFolder is snooping.
    NSLocalNetworkUsageDescription: 'This is only to find printers when you print. HeirFolder works the same if you don’t allow it.',
  };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${Object.entries(strings).map(([key, value]) => `  <key>${key}</key><string>${escapeXml(value)}</string>`).join('\n')}
  <key>NSHighResolutionCapable</key><true/>
  <!-- The page comes from HeirFolder's own server on this Mac, over plain HTTP. Nothing else may. -->
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict>
</plist>
`;
}

/** The SHA-256 of one file, from the SHASUMS256.txt that Node publishes with each version. */
export function checksumFor(sums: string, file: string): string {
  const line = sums.split('\n').map((l) => l.trim().split(/\s+/)).find(([, name]) => name === file);
  if (!line || !/^[0-9a-f]{64}$/.test(line[0])) throw new Error(`No checksum for ${file}`);
  return line[0];
}
