# Test strategy

The goal is to be confident that **the numbers are right, the data stays private and the family view always works**. Those are the three things that would hurt most if they broke, so most of the tests point at them.

## The layers

Counts are from 23 December 2026. For today's, run `npx playwright test --list` and `npm run test:unit`.

| Layer | Tool | What it proves | Count | Speed |
|---|---|---|---|---|
| Unit | `node:test` via `tsx` | Money maths, the Android release version from the git tag and the APK signature check, the public home page and privacy policy (links, the Google permission named matches the one the apps ask for), rounding, currency conversion, net-worth rules, date boundaries, encryption, validation, profiles, the no-vault check, CSV parsing and import rules, the getting-started checklist, profile rename and delete, partial imports and guide-step import, the .exe launcher and how it serves files, the API core run with no server and in-memory storage, saves that overlap, Node and Web Crypto engines agreeing (RFC 7914 vectors, fixed vault files made by each, vaults moving between them, cut-down tags refused), opening a vault file made elsewhere (damaged, crafted or too-costly files refused), Google Drive sync between two simulated devices against a fake Google over real HTTP (uploads, pulls, conflicts and each way of settling one, merging record by record (three-way using Drive's revision history, deletions, picks, the two-way fallback, owner only, never a different vault), a different vault never pulled in, offline, 429/500/503/403, expired and revoked tokens, a Drive copy put in the bin), a family passphrase for each person (adding, renaming, removing one re-locks the vault with a new key, vaults from before this), sharing with Google accounts and copies of a shared vault (refreshed, kept when sharing stops, never swapped for another vault), the HeirFolder window on Windows, the iPhone app's settings and icons, the brand's files, Google sign-in (PKCE, one-use state, stale links, refused consent, unticked Drive permission), the secret guard for Google client files and tokens, three-way merge rules record by record (added, changed and deleted on either side, both sides changing the same record, deep equality, tidying links to deleted records), the phone's sign-in (silent token renewal, taken-back permission, revoke on disconnect) and adding a profile from Drive on its launch screen (never on the desktop's) | 743 | ~5 s |
| API | Playwright `request` | Auth, profiles, role permissions, every validation rule, referential integrity, security headers, malformed input, spreadsheet import, renaming and deleting profiles, importing only the ready rows, a family passphrase for each person | 177 | seconds |
| Packaged app | Playwright, against the real executable | The single-file Windows app starts with an empty data folder, serves its embedded page, creates the first profile and keeps the vault in the data folder. Its installer installs, updates and uninstalls | 7 + 6 for the installer, on Windows in CI | ~1 min with the build |
| Mac app | Playwright's test runner, driving the real app through macOS's accessibility tools | HeirFolder.dmg on an Intel Mac for every change, and on an Apple chip one every night when GitHub has one free: installing, creating a profile in its window, printing, saving a download, Google's sign-in in the browser and back (against the fake Google), closing, a crash, a taken port, updating, and what macOS says the first time a downloaded copy is opened | 14, in CI | ~7 min |
| Serverless build | Playwright + the same page objects, Pixel 7 | The build the Android app will run, served as plain files with no API: first launch, data kept after a restart, only encrypted data in storage, family is read only, validation, CSV template and import, no request leaves the device, opening a vault file made on the PC, locking when the app goes to the background; Google Drive sync with a stand-in for Android's sign-in (connect, add the PC's profile from Drive and get its later edits, wrong passphrase, refused consent, conflict, taken-back permission, disconnect, merging a conflict, Google's screen not locking the app, no sync where there's no sign-in); opening a vault someone shared and the reminder to refresh it; exchange rates on sign-in and on demand, and when offline; and on an iPhone, downloads and printing handed to iOS (with a stand-in for its native side) | 32 | ~10 s |
| Android app | Appium (UiAutomator2) + WebdriverIO, TypeScript, on an Android 15 emulator in CI | The real APKs. Debug build: fresh install and first launch, creating a profile, locking in the background, every screen fitting the phone's width with long names and big values listed, data kept after the app is closed, family read only, Android's own flags for screenshot blocking and backups (read with adb), rotation, the native Google sign-in plugin being there (Add from Google Drive, Settings). Signed release build, driven through Android's accessibility tree because its WebView can't be inspected: it starts, isn't debuggable, carries the tag's version and blocks screenshots. Its signing certificate is checked against the key registered with Google | 12 debug + 3 release | ~10 min with the emulator |
| iPhone app | Appium (XCUITest) + WebdriverIO, TypeScript, on an iPhone simulator in CI and every night | The same journeys as on Android, plus what only the iPhone has: the native file plugin, the share sheet, the print panel, and Google's sign-in in Apple's sheet (opening it and cancelling) | 14 | ~20 min, when GitHub has a Mac free |
| Google Drive sync | Playwright `request` and Chromium, against a fake Google, on an HeirFolder server of their own | Connecting Google through the real redirect, uploads after edits, the phone's edits arriving (made by re-encrypting the Drive copy with the same core code the phone runs), sign-in fetching the latest copy, conflicts and all four choices (a merge with a choice per record changed on both, picks checked), offline, a revoked sign-in, a deleted Drive copy, a slow Google not holding up sign-in, permissions, and no token ever in a response. Sharing with family: read-only access for one Google account, stopping it, picking a shared vault in Google's file picker, keeping an own copy, and what the family member sees when the owner stops sharing or removes their passphrase | 40 API + 14 browser | ~1 min |
| End to end | Playwright + page objects | Real user journeys in real browsers, as owner and as family, on desktop and mobile, and every screen at the widths of a small, medium and large phone (320, 360 and 412 px) (nothing wider than the screen; tables become labelled cards) | 173 per desktop browser, 14 on mobile, plus 20 setup/baseline/settings tests | ~1 min for the Chromium run |

The pyramid is deliberate. Exact arithmetic (for example, "COP 650,000,000 at 4,000 is exactly $162,500.00") is tested where it's cheap and precise, in unit tests. The UI tests check that journeys work and that the right numbers reach the screen. They don't re-test every rounding rule through a browser.

## How the suite is organised

```
tests/
  unit/            fast, pure logic: money, summary, crypto, sync, sharing, validation
  api/             REST API tests, with their own fixtures for owner / family / anonymous
  e2e/             browser journeys
  pages/           page objects: one class per screen, locators in one place
  fixtures/        custom Playwright fixtures (page objects + a self-cleaning API client)
  data/            factories that build valid test data with unique names
  sync/            Google Drive sync and sharing (API and browser), on their own server
  local/           the serverless build the phones run, in a phone-sized browser
  exe/             the packaged HeirFolder.exe and its window
  installer/       HeirFolder-Setup.exe: install, update, uninstall (Windows in CI only)
  mac/             HeirFolder.dmg: install, use, update (Macs in CI only)
  mobile/          the real Android and iPhone apps, with Appium
  support/         constants, the typed API client, and offline fakes of the rate service and Google
  auth.setup.ts    signs in once per role and saves the session
```

### Project pipeline

```
setup ─► baseline ─► api · chromium · firefox · webkit · mobile ─► global-state
```

- **setup** signs in through the real login page as both roles and saves the session (storage state), so other tests start signed in.
- **baseline** checks *exact* totals against the untouched demo data. It runs before anything can change that data.
- **api / browsers / mobile** run fully in parallel.
- **sync-api ─► sync** run against a second HeirFolder server and a fake Google (`tests/support/fake-google-server.ts`). Connecting a Google account is a setting for the whole app, so these tests have that server to themselves and run one at a time.
- **global-state** changes things every other test depends on (exchange rates, reporting currency). It runs last as a *teardown* project, in serial mode, and restores the original values in `afterAll`.

## Keeping tests independent

The biggest risk in a parallel suite is tests interfering with each other. The rules:

1. **Tests only change data they created.** Seed data may be read, never edited or deleted.
2. **Every name is unique** (`uid()` in the factories), so parallel tests never match each other's rows.
3. **Set-up goes through the API, not the UI.** The `ownerApi` / `seed` fixtures create what a test needs in milliseconds and **delete it automatically** after the test, even if the test fails.
4. **Shared settings are isolated** in the `global-state` project (see above).
5. **No test touches the internet.** The server fetches exchange rates from an offline fake of the rate service (`tests/support/fake-rates-server.ts`), started by Playwright next to the app. By default it serves rates older than the demo vault's, so sign-ins never move the baseline figures. Tests that need another answer (newer rates, HTTP 503, a 10-second delay, missing COP) set it through the fake's `/__scenario` endpoint, in the serial `global-state` project. The phone build's tests have a fake rate service of their own.
6. **Tests never share a profile.** Each test that needs one creates its own with a unique name through the `tempProfiles` fixture, which deletes it again afterwards (vault and all), signing in on its own request context so it never disturbs the test's session. The `freshProfile` fixture builds on it for tests about what a first-time user sees: it creates an empty profile and signs the test's own browser in to it (those tests start signed out, because signing a browser in to another profile ends the session it had). The test data folder (`.tmp/test-data`) is emptied and re-seeded with only the Demo profile at the start of every run.
7. **The clock is frozen.** The server runs with `KINFOLIO_TODAY=2026-12-01`, so "needs review" and "stale rates" behave the same every day of the year.
8. **Where exact values can't be pinned down** (the live summary while other tests add items), tests check invariants instead. For example, net worth must always equal assets minus debts, and per-country totals must add up to the overall totals.

## What's covered, by risk

**Wrong numbers**
- Integer-only money maths, half-away-from-zero rounding, conversion through USD without drift, ownership shares to 2 decimal places.
- Hand-calculated expected totals for the demo data, checked in unit tests *and* on screen.
- Amount parsing that refuses ambiguous input ("4.500.000", "1,23") instead of guessing.
- Boundaries: 0, 0.01%, 100%, 100.01%, `MAX_SAFE_INTEGER`, leap days, exactly-180-days versus 181.

**Data exposure**
- Every protected endpoint refuses anonymous requests (table-driven).
- The family passphrase is read-only: every write is refused with 403, and the test confirms nothing changed.
- Session cookie flags, forged cookies, sign-out isolation, idle expiry.
- Encryption: no plaintext on disk, tamper detection, key-slot swapping can't escalate family to owner, Unicode passphrase normalisation.
- Mass assignment and `__proto__` injection are ignored. Path traversal can't read source files. User text can't inject HTML (XSS test).
- Profiles: one profile's passphrases never open another, a session only sees its own profile's data, changes don't leak across profiles, signing in to a second profile ends the first session in that browser, and unknown or path-like profile ids are refused.
- Renaming and deleting a profile: only its owner, signed in to that same profile (family, signed-out users and other profiles' owners are refused, table-driven). Delete also needs the owner passphrase typed again and the profile's name; every refusal is checked to delete nothing and leave the session working. A successful delete removes the vault file and ends every session on it, including family's in another browser.
- Requests addressed to any host other than localhost are refused (a guard against DNS rebinding, since creating a profile needs no sign-in).
- CI fails if a vault or profile list is ever committed, by file name or by content (`npm run check:vaults`, unit tested in `vault-guard.test.ts`), and gitleaks scans every commit.

**Losing an edit when two devices sync**
- Sync compares each side with the last sync (Drive's revision id and the file's SHA-256), so a change on only one side moves across, and a change on both is a conflict where nothing is overwritten until the owner picks: a merge, this copy, the Drive copy, or both (the Drive copy becomes its own profile). A merge is three-way: the version both sides last shared comes from Drive's revision history, so a record changed or deleted on one side wins, and only records changed on both need the owner's choice. Every case is tested with two simulated devices, and again end to end.
- A Drive copy with different key slots (another vault, other passphrases) is never pulled in automatically. A download is never written over a save made while it was downloading.
- The fake Google (`tests/support/fake-google-server.ts`) checks PKCE, issues expiring access tokens, refuses revoked refresh tokens with `invalid_grant`, gives every upload a new revision, and can be told to fail the next requests (dropped connection, 401, 403, 429, 500, 503), be slow, or refuse consent. Tests make "the phone's" edits by opening the Drive copy with the passphrase and re-encrypting it with the same core code the phone runs.
- Only ciphertext reaches Drive (checked byte for byte), no Google token ever appears in an API response, and CI refuses a committed Google client file or token by name or content.

**Family opening the wrong thing, or losing access**
- Each family member's passphrase is tested alone: adding one, renaming it, and removing it, after which that passphrase no longer opens the vault, its sessions end and everyone else's still works. The last one can't be removed. A vault from before names (version 1) opens on the computer, and its one family passphrase is confirmed before it can be named.
- Sharing gives one Google account read-only access. Changing the account or removing the passphrase takes the old access away in Drive.
- On the family member's side: a copy is kept if the owner stops sharing, and the screen says so. If the owner re-locks the vault without them, **Refresh now** closes the vault on their screen and asks for a passphrase. After 3 months without a refresh, a reminder shows.
- The letter for the executor names every family member and never holds a passphrase (checked in the text and the page source). It fits a phone and prints without its buttons.

**A slow or stuck answer**
- A proxy that holds back one request (`tests/support/holding-proxy.ts`) shows a stuck answer doesn't delay the next page. With Google slowed to 15 seconds, moving between pages stays quick however often Settings is opened.
- When a session ends while a page is open, the next page is the launch screen, not an error.

**Bad data from a spreadsheet**
- The import is tested table-first in `import.test.ts`: 11 CSV shapes (quotes, line breaks inside values, byte-order mark, semicolons, tabs, CRLF), 16 ways of writing the same value that must be accepted, and 26 broken rows that must each be refused with one error on the right column.
- Three fixture files in `tests/data/import/` stand in for what real apps save: Excel in Colombia (semicolons, a byte-order mark, accents), Google Sheets (lower-case headings, a multi-line cell, a blank row, an extra column) and a file with a different problem on nearly every row. All of them are fictional.
- Contacts and documents have their own data-driven tables: spellings that must be accepted ("Solicitor", "Notario", "Passport", "Sí"), and rows that must be refused. Every template is checked to import nothing as downloaded and to be valid once its `#` examples are uncommented. Assets that name contacts or documents link to exactly one each, or say why not.
- API tests prove preview never writes, commit is all-or-nothing, the same file can't be imported twice, and an item added between preview and import is caught. Imported items are cleaned up after each test, debts before what they're secured on.
- Importing only the ready rows (`skipInvalid`): unit tests show all-or-nothing is still the default, only ready rows are planned, at least one is needed, and a debt secured on a row with problems is held back with it (and linked to the right new id when its row is fine). API tests check the response lists each skipped row with its problems, a fixed skipped row then imports on its own, an unreadable file is still refused as a whole, and family is still refused. End to end: skip a bad row, download it, check the CSV holds only that row with a "Problems" column, fix it and import it alone.
- Guide steps: a table of refusals (blank step, duplicate, order 2.5 or 0, unknown or ambiguous contact, two contacts), automatic numbering after existing steps and earlier rows, and an end-to-end import that shows the steps in order on the guide with the contact's phone number. Every import page shows the recommended order, with the current page marked.
- End to end: download the template, preview, fix and re-choose a file, import, and see a mortgage linked to its property. Import contacts, then an asset that names one. Import documents after fixing a row. Family can't reach any import page.

**The Windows app doesn't work**
- `npm run build:exe` bundles the server with esbuild and embeds the web page as assets in a copy of Node (single executable application). `tests/exe/` runs the same page objects against that executable with its own config (`playwright.exe.config.ts`): a new install opens on "Create your profile" with no demo profile, every page file comes from inside the .exe (and `..` can't climb out), the first profile's vault lands in the data folder, and both passphrases open it afterwards.
- `tests/exe/window.spec.ts` double-clicks the .exe on Windows with the real Edge: it opens its own window and no terminal, a second double-click joins the first, closing the windows stops the program, and a taken port is explained in a message box.
- CI builds and tests it on `windows-latest` (`.github/workflows/release.yml`) for every pull request, and attaches it to a GitHub Release on a `v*` tag.
- `tests/installer/` runs the real HeirFolder-Setup.exe on Windows in CI: choose Install and Finish, and HeirFolder opens with the profiles from an older copy in the same folder (originals untouched); the desktop and Start menu icons open it; an update is refused while HeirFolder is open and never replaces newer profiles; Google sign-in works with no set-up; and uninstalling removes everything but the profiles.
- Unit tests cover the launcher's choices: data in the Windows user folder unless a copy from before the installer has profiles beside it or `KINFOLIO_DATA_DIR` says otherwise, the built-in Google client giving way to the person's own, port validation, which browser shows the window (Edge, then Chrome, then the default browser), telling a closed window from one handed over to another process, how each system opens the browser, and safe file paths for embedded and on-disk files.

**The Mac app doesn't work**
- `tests/mac/` installs HeirFolder.dmg and uses it as a person would, on real Macs in CI (`.github/workflows/mac.yml`). A WebKit view inside an app can't be driven by Playwright, so the tests go through System Events, macOS's accessibility tool: they read the text and press the buttons VoiceOver would. That also shows the page is usable that way.
- They answer macOS's own questions as a person would: whether HeirFolder may look for printers on the network, and whether it may use Google to sign in.
- GitHub's Intel Macs are virtual, and macOS 26 can't draw icons on them, which holds up every alert and save panel in every app. `scripts/ci-mac-icons.sh` works around that before the tests, by patching macOS's icon service on that throwaway Mac. HeirFolder itself isn't changed.
- They cover what a page can't do by itself inside an app, and so what the app's own code does: the print panel, the save panel, and Google's sign-in, which opens in the browser and comes back.
- The server must never outlive its window: it stops when the window is closed, and when the app is killed.
- The signature is checked, because a broken one makes macOS call a downloaded app "damaged". The last test marks the app as downloaded and reads macOS's own warning, so the instructions can't drift from what people see.
- Unit tests cover the version in the app's Info.plist, the checksum of the Node download, the settings the window passes to the server, and the server stopping when its input ends.

**A first-time user gets lost**
- The getting-started checklist is unit tested table-first (what counts as "how to claim" written: blank, only spaces, only on a closed item) and end to end: it starts at 0 of 5, ticks off things added through the API (not only through its own links), links straight to the first item still missing instructions, stays hidden after a reload once hidden, comes back from Settings, and never shows for family or for the complete demo profile.
- Every empty list (assets, contacts, documents, the guide) shows what goes there, with working Add and Import links for the owner, and no links at all for family.
- Info icons: every overview total has one, its explanation is the button's accessible description (so a screen reader reads it on focus), hover shows it, a tap toggles it, Escape closes it, and it's reachable with the keyboard from the field it explains. A test also checks the icon doesn't change the field's label, so `getByLabel` still finds exactly one control.

**Family can't use it**
- Family lands on the guide, sees steps in order, phone and email links work, and there are no edit controls anywhere (checked on every page).
- The guide runs on a Pixel 7 viewport and prints cleanly (print media emulation).
- A multi-user test: the owner adds a step in one browser context, and family sees it straight away in another.

## Bugs the tests have found

- **A removed family member kept seeing the vault.** The owner re-locked the vault, the family member chose **Refresh now**, and the page said "Refreshed." with the old data still showing. The refresh now answers 401 once its session has ended, and the page goes back to the launch screen. Found by writing the browser test for it: the API and unit tests had checked the passphrase stopped working, but not what stayed on screen.
- **The executor letter was wider than a small phone.** Adding it to the list of screens checked at 320, 360 and 412 px showed it.

Every new screen goes in the lists at the top of `phone-layout.spec.ts`, and every change to the app comes with its tests in the same pull request.

## A real flaky test, and the fix

While building the suite, the "switch reporting currency" test passed on its own but failed in the full run. The trace showed the test navigating to the overview *while the save was still in flight*. When the save finished, the app's own redirect sent the page back to Settings. The fix was to wait for the "Settings saved." status before moving on, not to add a sleep or a retry. The suite was then run three times in a row with no failures.

## Why two tools for the phones

The phone apps' screens are the same web page as the desktop's, so Playwright tests them in Chromium in seconds, with the same page objects (`tests/local`). What a browser can't show is the device itself: installing the app, the platform's security settings, the app going to the background or being closed, and native screens such as the iPhone's share sheet. That's what Appium is for (`tests/mobile`). It drives the real apps, switching between the native layer and the web view inside them. It's slower, so it covers only what Playwright can't.

One TypeScript project drives both phones. `specs/shared` holds the journeys both apps must pass (first run, a profile, money in three currencies, locking on background, data surviving a restart, rotation), run on an Android emulator with UiAutomator2 and on an iPhone simulator with XCUITest, through the same page objects. `specs/android` checks what only Android has (adb's view of `FLAG_SECURE` and backups, the Google sign-in plugin), and `specs/ios` checks the iPhone's share sheet and print panel, which stand in for downloads and printing there. The iPhone tests (`.github/workflows/ios.yml`) run for every change on an Intel Mac with Xcode 26, and every night with Xcode 27 when GitHub has an Apple silicon Mac free.

## Running it

```bash
npm run test:unit                # unit tests only
npm run test:api                 # API tests only
npm run test:e2e                 # Chromium journeys
npm run test:smoke               # tests tagged @smoke
npx playwright test --project=local  # the serverless build (Android engine)
npm run build:exe && npm run test:exe  # the packaged app (its window tests need Windows)
npx playwright test --project=sync-api --project=sync  # Google Drive sync, against the fake Google
cd tests/mobile && npm ci && npm run drivers:android && npm run test:android   # Appium, emulator running, APK built
cd tests/mobile && npm ci && npm run drivers:ios && npm run test:ios           # Appium on a Mac, simulator build made
npm test                         # everything, every browser
npx playwright test --ui         # interactive mode
npm run report                   # open the last HTML report
```

## Next steps

- Accessibility scans with `@axe-core/playwright` on every page.
- Visual regression snapshots for the overview and the guide.
- Brute-force protection on sign-in (lock out after repeated failures), with tests that use their own server instance so the lockout can't affect other tests.
- Contract tests generated from an OpenAPI description of the API.
