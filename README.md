# HeirFolder

[![CI](https://github.com/ameriscottesting/heirfolder/actions/workflows/ci.yml/badge.svg)](https://github.com/ameriscottesting/heirfolder/actions/workflows/ci.yml)
[![Test report](https://img.shields.io/badge/Playwright-latest%20report-2EAD33?logo=playwright)](https://ameriscottesting.github.io/heirfolder/report/)

**An encrypted record of everything you own in any country and any currency, with a plain-language guide for your family if something happens to you.**

HeirFolder is also a showcase for a **Playwright + TypeScript test suite**: about 1,600 automated tests, from unit and API tests to journeys in three browsers, Google Drive sync between devices, the real Windows app and its installer, and the real Android and iPhone apps with Appium. They run in GitHub Actions on every pull request (the iPhone ones whenever GitHub has a Mac free, and every night). The latest HTML report is published to GitHub Pages, next to the app's [home page](https://ameriscottesting.github.io/heirfolder/) and [privacy policy](https://ameriscottesting.github.io/heirfolder/privacy/) (source in `site/`).

> Every name, number and institution in this repository is fictional demo data.

![Overview](docs/images/overview.png)

| Family guide on a phone | Launch screen: a tile per profile |
|---|---|
| <img src="docs/images/family-guide-mobile.png" width="300"> | <img src="docs/images/login.png" width="480"> |

## What it does

- **One register for everything:** bank accounts, pensions, property, investments, life insurance, mortgages and loans, in any country and any of about 155 currencies, each item in its own currency (with the right decimals: none for yen, three for Kuwaiti dinars).
- **Net worth in one currency:** your share of joint items, debts subtracted, totals by country and by type. Life insurance is shown separately as a payout on death.
- **Amounts written your way:** 1,234.56, 1.234,56 or 1 234,56, for what you see, what you type and the spreadsheets you import.
- **A family guide:** ordered first steps, then country by country: how to claim each item, who to call and where the papers are. It's printable.
- **Profiles:** one install can hold several people's records. The launch screen shows a tile per profile, and each profile has its own encrypted vault. The owner can rename a profile or delete it (and its vault) from Settings.
- **Two roles:** you (the owner) can edit. Your next of kin gets a read-only view, and each family member can have their own family passphrase.
- **Reminders:** items not reviewed for 180 days and exchange rates older than 30 days are flagged.
- **Help along the way:** a getting-started checklist on the overview ticks itself off as you add things, every empty page says what goes there and how to add or import it, and info icons explain the tricky fields and totals.

See **[docs/DATA-MODEL.md](docs/DATA-MODEL.md)** for every field and the reasoning behind it.

## The test suite

See **[docs/TEST-STRATEGY.md](docs/TEST-STRATEGY.md)** for the full strategy. Highlights:

- **Page Object Model** and **custom fixtures**. Tests read like user stories, and locators live in one place.
- **Accessible locators** (`getByRole`, `getByLabel`). The app is built with real labels, so the tests double as an accessibility check.
- **Set up through the API, assert through the UI.** A self-cleaning API fixture creates test data in milliseconds and deletes it afterwards.
- **Role-based testing:** owner and family sessions are saved once (storage state). There's a multi-context test where an owner edit appears for family immediately.
- **Table-driven API tests** for 20 validation rules, every protected endpoint and every forbidden write.
- **Security checks:** XSS, mass assignment, prototype pollution, path traversal, cookie flags, forged sessions, encryption tamper detection.
- **Deterministic time:** the server's clock is frozen during tests, so date rules never flake.
- **Google Drive sync tested offline:** a fake Google checks PKCE, expires and revokes tokens, keeps file revisions and injects failures on demand, so two-device sync, conflicts and outages are all tested without touching the internet.
- **Project pipeline:** `setup → baseline → parallel browsers → global-state teardown` keeps parallel tests isolated.
- **CI:** type-check, unit tests and a secret scan, then Chromium, Firefox and WebKit in parallel jobs. Reports are merged into one HTML report and published to GitHub Pages, with traces, screenshots and video on failure.

```bash
npm run test:unit      # unit tests, a few seconds
npm run test:api       # API tests
npm run test:e2e       # Chromium end-to-end tests
npm run test:smoke     # @smoke-tagged tests only
npm test               # everything, all browsers
npx playwright test --ui
```

## Getting started

Requires **Node.js 22** or later.

```bash
npm install
npx playwright install      # browsers for the tests
npm run vault:demo          # adds a "Demo" profile of fictional sample data
npm start                   # http://localhost:4310
```

Pick the **Demo** tile. Demo passphrases: owner `demo-owner-passphrase`, family `demo-family-passphrase`.
Running `npm run vault:demo` again resets the demo data and leaves every other profile alone.

## Windows app

Download **HeirFolder-Setup.exe** from the [latest release](https://github.com/ameriscottesting/heirfolder/releases/latest) (or from the "Windows and Mac apps" workflow's artifacts), run it and choose **Install**. HeirFolder is then on your desktop and in the Start menu. It installs for your Windows account only, so it needs no administrator password.

- The installer isn't code-signed, so Windows SmartScreen may say it's from an unknown publisher the first time: choose **More info → Run anyway**.
- **To update,** close HeirFolder and run the newer HeirFolder-Setup.exe. **To uninstall,** use Windows' **Settings → Apps → Installed apps**. Neither touches your profiles.
- HeirFolder opens in **its own window**, with no terminal, tabs or address bar. **Closing the window stops HeirFolder.** If you changed something just before, it finishes sending it to Google Drive first (15 seconds at most).
- The window is shown by Microsoft Edge, which comes with Windows, or by Chrome if Edge has been removed. With neither, HeirFolder opens in your default browser, and a small message stays open: choose **OK** on it to stop HeirFolder. The window's browser files are kept apart from your everyday browsing, in `%LOCALAPPDATA%\HeirFolder`; they hold no vault data and can be deleted while HeirFolder is closed.
- The first time, there are no profiles, so the page asks you to **create your profile**: your name and two passphrases. That creates your encrypted vault.
- Everything is kept in **`%APPDATA%\HeirFolder`** (paste that into File Explorer's address bar to open it). Back up that folder. To move HeirFolder to another computer, install it there and copy the folder across.
- **Used HeirFolder.exe before there was an installer?** Its profiles are in a `data` folder next to it. Save HeirFolder-Setup.exe in the folder that holds HeirFolder.exe and `data`, and run it from there: it copies your profiles, Google Drive connection included, and leaves the originals alone. From then on use the new icon, because the old copy doesn't see changes made in the new one (unless both sync with Google Drive).
- **Google Drive sync** has nothing to set up: HeirFolder's own Google sign-in is built in.
- Double-clicking again while it's running opens another window on the same HeirFolder. It stops when the last one is closed.
- It doesn't need Node.js or anything else installed. It's large (around 100 MB) because it carries its own copy of Node.

Build it yourself with `npm run build:exe` (makes `dist/HeirFolder.exe` on Windows, `dist/heirfolder` on macOS or Linux), and test the built file with `npm run test:exe`. On Windows, `npm run build:installer` then makes `dist/HeirFolder-Setup.exe` with [Inno Setup](https://jrsoftware.org/isinfo.php) (`installer/heirfolder.iss`). CI builds both on Windows for every pull request, and installs, updates and uninstalls it for real. Pushing a tag such as `v0.2.0` publishes it as a GitHub Release.

## Mac app

Download **HeirFolder.dmg** from the [latest release](https://github.com/ameriscottesting/heirfolder/releases/latest), open it and drag **HeirFolder** onto the **Applications** folder. One download works on every Mac with macOS 12 or later, with an Apple chip or an Intel one.

- **The first time you open it,** macOS says it can't check HeirFolder, because the app isn't registered with Apple yet. Choose **Done**, then go to **System Settings → Privacy & Security**, scroll down to **Security**, choose **Open Anyway** and enter your Mac's password. macOS asks only once for each version you install.
- HeirFolder opens in **its own window**, shown by WebKit, which comes with macOS. **Closing the window stops HeirFolder**, after it finishes sending any change to Google Drive.
- Everything is kept in **`~/Library/Application Support/HeirFolder`** (in Finder, **Go → Go to Folder** and paste that). Back up that folder.
- **To update,** close HeirFolder and drag the newer one to Applications, replacing the old one. **To uninstall,** drag HeirFolder from Applications to the Bin. Neither touches your profiles.
- **The first time you print,** macOS asks whether HeirFolder may find devices on local networks. That's only to look for printers.
- **Google Drive sync** has nothing to set up. macOS asks whether HeirFolder may use google.com to sign in: choose **Continue**. Google's sign-in opens in your browser, then brings you back to HeirFolder.

Build it yourself on a Mac with `npm run build:mac`, which makes `dist/HeirFolder.dmg`. The window is `mac/HeirFolder/main.swift`; behind it, a copy of Node runs the same server as the Windows app. CI builds it for every pull request, then installs and uses it on an Intel Mac (`.github/workflows/mac.yml`), and does the same every night on one with an Apple chip when GitHub has one free (`mac-apple-chip.yml`).

## Android app

`mobile/` wraps the serverless build in a native Android app with [Capacitor](https://capacitorjs.com). Vaults are kept in the app's private storage, encrypted exactly as on the PC. The app:

- locks the moment it goes to the background, so the next person to pick up the phone needs a passphrase
- blocks screenshots, screen recording and the recent-apps preview
- is left out of Android's cloud backup and device-to-device transfer
- can open a vault file copied over from the PC (**Open a vault file** on the launch screen; this works on the PC too)
- syncs with Google Drive, like the PC: **Add from Google Drive** on the launch screen brings over a profile your computer synced, and it stays in step from then on. Sign-in is Android's own (Google Identity Services, in a small native plugin), and nothing long-lived is stored by the app.

Download **HeirFolder.apk** from the [latest release](https://github.com/ameriscottesting/heirfolder/releases/latest) and open it on your phone (Android 7 or later; allow installing from your browser or file manager when asked). It's signed with HeirFolder's own key, the one registered for Google sign-in, and each release installs over the last.

CI builds two APKs on every pull request and tests both on an Android emulator with Appium: the debug build, which the full suite drives through its WebView, and the signed release build, which must start, be non-debuggable, carry the version from the tag and still block screenshots. A step also checks the release APK's signing certificate matches the key registered with Google, so a wrongly signed build fails before anyone installs it. Pushing a tag such as `v1.0.0` publishes HeirFolder-Setup.exe, HeirFolder.dmg and HeirFolder.apk together as a GitHub Release, with the APK's version taken from the tag.

```bash
cd mobile && npm install      # needs Node 24, JDK 21 and the Android SDK
npm run apk:debug             # android/app/build/outputs/apk/debug/app-debug.apk
```

## iPhone app (in progress)

`mobile/ios` wraps the same serverless build in a native iPhone app, also with Capacitor (iOS 16 or later). It's being built in steps towards the App Store; so far the app:

- keeps vaults in the app's own storage and locks when it goes to the background, as on Android
- covers its screen in the app switcher, since iOS can't block screenshots the way Android does
- hands downloads (the CSV template, skipped rows) to the iOS share sheet, and the Family guide to the iOS print panel, because the iPhone's web view ignores both
- syncs with Google Drive like the Android app: Google's sign-in opens in Apple's sign-in sheet, and the permission is kept in the iPhone's Keychain (set-up: [docs/GOOGLE-SETUP.md](docs/GOOGLE-SETUP.md), step 7b)

Signed TestFlight builds are next. No Mac is needed: CI builds the app with Xcode on GitHub's macOS runners, launches it on an iPhone simulator, checks the web app loaded with no errors, then runs the Appium suite on it: the same journeys the Android app is tested with (`tests/mobile/specs/shared`), plus the share sheet, the print panel and Google's sign-in sheet. On a Mac you can build it yourself:

```bash
cd mobile && npm install      # needs Node 24 and Xcode 27
npm run ios:simulator         # or: npx cap open ios
```

## Using it for real

Start HeirFolder and choose **Add a profile** on the launch screen (or run `npm run vault:new`). Enter your name and two passphrases: yours, and one for your next of kin. Each person who uses this install gets their own profile and tile.

A new profile opens on the overview with a **Getting started** checklist: five steps that make the vault useful to your family. Each ticks itself off however you do it (typing, or importing a spreadsheet), and the checklist goes away once all five are done. You can hide it sooner; Settings brings it back.

![Getting started checklist](docs/images/getting-started.png)

Everything lives in the `data/` folder of the install:

```
data/
  profiles.json                 the names on the tiles and which file each one opens
  demo.kinfolio.json            the demo profile
  sam-rivera.kinfolio.json      one encrypted vault per profile
```

- The `data/` folder is **ignored by Git**, and CI fails (`npm run check:vaults`) if any vault or profile list is ever committed, whatever it's called. Only the demo data, which is generated from source code, belongs in the repository.
- Profile names are visible on the launch screen before anyone signs in. Everything else is encrypted with that profile's passphrases (AES-256-GCM, scrypt).
- **Back up the `data/` folder** (for example to a USB stick in your fireproof box, or cloud storage). It's encrypted, but treat it as sensitive anyway.
- **Write the family passphrase down** and keep it with your will or with your lawyer. If both passphrases are lost, the data cannot be recovered. That's the point of the encryption.
- Store the last 4 digits of account numbers, never full numbers or passwords. The app rejects anything that looks like a full account number.
- The server only listens on `localhost` and refuses requests addressed to any other host name. It's a personal tool, not something to put on the internet.
- Upgrading from a version before profiles? An existing `data/vault.kinfolio.json` is picked up automatically: as **Demo** if the demo passphrase opens it, otherwise as **My vault**. The file isn't moved or changed.
- Set `KINFOLIO_DATA_DIR` to keep the data folder somewhere else.
- **A family passphrase for each person:** in **Settings → Family passphrases** the owner can give each family member (say, a spouse and a sister) their own passphrase, rename them, and remove one. Removing one re-locks the vault with a new key, so that passphrase stops opening it, while everyone else's keeps working. A vault holds up to 8. A vault made before this shows its one family passphrase as waiting to be confirmed: type it once there so it keeps working when you remove someone else.
- **Renaming or deleting a profile:** sign in with the owner passphrase and go to **Settings → Profile**. Renaming only changes the name on the tile. Deleting removes the tile *and deletes the vault file*, so it asks you to type the profile's name and your passphrase again. Family can't do either. A backup of the `data/` folder is the only way to get a deleted profile back.

## Importing from a spreadsheet

Already keep a list in a spreadsheet? **Import from spreadsheet** is on the Assets & debts, Contacts and Documents pages, and **Import steps** is on the Family guide. Each has its own template.

Importing everything? Go in this order (every import page shows it too):

1. **Contacts**, so assets and guide steps can name them.
2. **Documents**, so assets can name them.
3. **Assets & debts**: they can name contacts, documents and what a debt is secured on.
4. **Family guide steps**: each can name one contact.

For each one:

1. **Download the template** (a CSV file) and open it in Excel, Google Sheets or Numbers. Add one row per item, then save it as CSV.
2. **Choose the file.** HeirFolder checks every row with the same rules as the Add item form and shows what it found, row by row. Nothing is saved yet.
3. If every row is ready, press **Import**. If some rows have problems, you can either:
   - **fix them** in your spreadsheet and choose the file again (everything is then imported together), or
   - **import the rows that are ready** and skip the rest. HeirFolder then lists the skipped rows and offers them as a CSV with a "Problems" column. Fix that file and import it on its own: the rows already imported aren't in it, so nothing is refused as a duplicate.

![Import preview](docs/images/import.png)

- For assets, only **Name, Type, Country and Value** are needed. A blank currency means the country's own, blank dates mean today, and blank ownership means sole.
- For contacts: **Name, Role, Country**, and a phone number or an email. "Solicitor" and "Notary" count as Lawyer.
- For documents: **Title, Type, Country and Where the original is**. "Needs apostille" is Yes or No.
- For guide steps: **Step**, plus optional **Details**, **Order** (blank means after the steps already there, in file order) and **Contact** (one contact already in HeirFolder).
- Nothing is imported **unless you choose**: by default one bad row stops the whole file, so you never end up with half a spreadsheet by accident. Skipping bad rows is a separate button that says how many rows it will import and skip.
- A mortgage secured on a row that has a problem is held back with that row, so a debt is never imported without what it's secured on.
- **Names must be unique** (titles, for documents). Importing the same file twice is refused rather than doubling everything, and it's how assets can name contacts and documents unambiguously.
- A mortgage or loan can name what it's **secured against**: something already in HeirFolder, or another row of the same file.
- **Dates must be YYYY-MM-DD.** Excel sometimes rewrites dates in your computer's format when it saves a CSV. HeirFolder refuses those rather than guess whether 03/04 is March or April, and says so on the row.
- Amounts are read like the form reads them (`1,234.56`, `£1,234`, `COP 4,500,000`). Debts are positive amounts owed.
- An asset's **Contacts** and **Documents** columns list names already in HeirFolder, separated by `;` (e.g. `Priya Shah; Andrés Restrepo`). A name HeirFolder doesn't know is flagged on that row.
- Rows whose name starts with `#` are skipped, which is how the template's examples stay out of your data.

## Exchange rates

When the owner signs in, HeirFolder fetches current rates from US dollars to each currency the vault uses
(its items, its saved rates and its totals currency) from [Frankfurter](https://frankfurter.dev): free,
no API key, 200+ currencies from central banks and other official sources. The Windows, Mac, Android and iPhone apps all do this.

- Sign-in waits at most 5 seconds for it. If the service is down or sends something odd, sign-in still works, your saved rates are kept, and **Settings** says what went wrong. The usual "rates are out of date" warning appears once they pass the age you set.
- Fetched rates only replace saved ones when they're for a later date, so rates you type in by hand aren't overwritten with older ones. A currency that has no rate yet gets one straight away.
- If the service has no rate for a currency you use, **Settings** names it and you type that one in; later updates keep it.
- **Settings → Update rates now** fetches again on demand. You can still type rates in yourself.
- Family sign-ins never fetch rates.

On the desktop, these environment variables change it:

| Setting | Default | |
| --- | --- | --- |
| `KINFOLIO_RATES_URL` | `https://api.frankfurter.dev/v2/rates?base=USD` | HeirFolder adds `quotes=` with the currencies it needs. Any service that returns Frankfurter v2 rows or a `{ base, date, rates }` object, for example `https://open.er-api.com/v6/latest/USD` ([ExchangeRate-API](https://www.exchangerate-api.com/docs/free), which asks for a credit link). Set to `off` to turn automatic rates off. |
| `KINFOLIO_RATES_TIMEOUT_MS` | `5000` | How long sign-in waits for the rate service. |

The only thing sent to the rate service is that URL, which lists the currency codes you use. No vault data is ever sent to it.

## Google Drive sync

HeirFolder can keep a profile's vault in a **HeirFolder** folder in your Google Drive, so your phone can open the same profile (the Android app has the same sync, see above). Set-up is a one-time job in the Google Cloud console: see **[docs/GOOGLE-SETUP.md](docs/GOOGLE-SETUP.md)**. Then, in **Settings → Google Drive sync**, choose **Connect Google Drive**, sign in, and choose **Sync this profile**.

- **Share with family:** once a profile syncs, **Settings → Family passphrases** can share it with each family member's Google account (read-only). Google emails them a link. Stopping sharing, or removing their passphrase, takes their access away in Drive. HeirFolder still only asks Google for `drive.file`.
- **Opening a vault shared with you:** on the family member's computer or phone, **Open a vault shared with me** on the launch screen opens Google's file picker. They pick the file under *Shared with me* once (that's how `drive.file` lets HeirFolder read it), then type their family passphrase. HeirFolder keeps a copy on the device and another in their own Google Drive, and refreshes both each time they open it. A banner shows when it was last refreshed. If the owner's file goes away (they stop sharing, or their Google account is closed), the copy is kept as it was.
- **Reminders and the executor letter:** if a family member's copy hasn't been refreshed for over 3 months, the banner asks them to refresh it. **Print a letter for your executor** (Settings → Family passphrases) prints a letter to keep with your will: where the vault is, how to install and open HeirFolder, and who has a family passphrase, with a blank line to write where each one is kept. It never contains a passphrase.
- Only the **encrypted** vault file goes to Drive, exactly as it sits in `data/`. Google can't read it, and your passphrases never leave the computer.
- HeirFolder asks for the narrowest Drive permission (`drive.file`): it can only see files it created, nothing else in your Drive.
- After each change HeirFolder uploads the vault a few seconds later. Before you sign in, it fetches the latest copy (waiting at most 5 seconds). **Sync now** does both at any time.
- If the profile changed on both devices since the last sync, nothing is overwritten. Settings shows a conflict and you choose: merge both copies, keep this computer's copy, keep the Drive copy, or keep both (the Drive copy becomes a separate profile). Drive keeps earlier versions of the file as well.
- **Merge both copies** works record by record. HeirFolder fetches the version both devices last shared from Drive's history, keeps every record added, changed or deleted on only one side, and asks you only about records changed on both, showing the two versions side by side. Links to anything that was deleted are tidied away. If Drive no longer has that shared version, nothing deleted is lost: every record that differs asks for a choice instead.
- The Google sign-in is saved in `data/google-token.json`, readable only by your Windows account. **Disconnect Google Drive** revokes it with Google and deletes it. Like everything in `data/`, it is never committed: CI also refuses any Google client file or token, by name or content.

## How the data is protected

The vault is encrypted with **AES-256-GCM** using a random data key. That key is wrapped once for each passphrase, with a key derived from it using **scrypt**: the owner's and each family member's. Any of them can open the vault, and which one opened it decides the role. The owner also has a keyring, sealed with the owner's own key, that holds each family passphrase's name and wrapping key. That lets the owner remove one person: the vault gets a new data key, re-wrapped for everyone who stays, without anyone else's passphrase being needed. The role is bound into the encryption, so relabelling a key slot doesn't turn the family passphrase into the owner's. Decrypted data is only held in memory while someone is signed in, and sessions expire after 15 minutes idle.

## Project layout

```
src/shared/    types, money maths, net-worth summary, validation (used by server and browser)
src/core/      the API's rules, the vault format, profiles, demo data, Web Crypto engine: no Node needed
src/server/    the desktop app: localhost web server, data folder on disk, Node's crypto
src/client/    the web app: plain TypeScript, no framework; local*.ts runs it with no server
mobile/        the Android and iPhone apps (Capacitor) around the serverless build
scripts/       create a demo vault or your real one
tests/         unit, api, e2e, local (serverless), mobile (Appium: Android + iPhone), page objects, fixtures
docs/          data model, test strategy, Google set-up
```

Everything the API does (who may do what, validation, every change to the vault, the encrypted file format) lives in `src/core`, which takes plain request objects and has no Node imports (a separate type-check enforces that). The desktop server in `src/server` is a thin layer that adds HTTP, cookies and files on disk. That split is what will let an Android build run the same core with no server.

The desktop app has **no runtime dependencies**. It uses only Node's built-in modules, which keeps the attack surface small for something holding financial data.

The **serverless build** (`npm run build:local`, written to `dist/local/`) is the same app with the API, encryption and vaults running in the page, which is how the Android app will work. Vaults are kept in the browser's IndexedDB, encrypted exactly as on the desktop. Web Crypto provides AES-256-GCM. It has no scrypt, so that one function comes from [`@noble/hashes`](https://github.com/paulmillr/noble-hashes), an audited library with no dependencies of its own and the build's only one. Unit tests prove a vault made by either engine opens in the other, against fixed vault files and the RFC 7914 test vectors.

## Disclaimer

HeirFolder helps your family *find* things. It isn't a will and isn't legal or financial advice. With assets in several countries, ask a lawyer whether you need a will in each jurisdiction.

## Licence

Copyright © 2026 ameriscottesting. All rights reserved. The code is public so it can be read and reviewed, but it isn't open source: you may not use, copy, modify or distribute it, or publish apps built from it, without written permission. See [LICENSE](LICENSE).
