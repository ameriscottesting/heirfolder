# Kinfolio

[![CI](https://github.com/ameriscottesting/kinfolio/actions/workflows/ci.yml/badge.svg)](https://github.com/ameriscottesting/kinfolio/actions/workflows/ci.yml)
[![Test report](https://img.shields.io/badge/Playwright-latest%20report-2EAD33?logo=playwright)](https://ameriscottesting.github.io/kinfolio/)

**An encrypted record of everything you own across the US, the UK and Colombia, with a plain-language guide for your family if something happens to you.**

Kinfolio is also a showcase for a **Playwright + TypeScript test suite**: 131 unit tests, 75 API tests and cross-browser and mobile end-to-end tests, run in GitHub Actions on every push. The latest HTML report is published to GitHub Pages.

> Every name, number and institution in this repository is fictional demo data.

![Overview](docs/images/overview.png)

| Family guide on a phone | Unlock screen |
|---|---|
| <img src="docs/images/family-guide-mobile.png" width="300"> | <img src="docs/images/login.png" width="480"> |

## What it does

- **One register for everything:** bank accounts, pensions, property, investments, life insurance, mortgages and loans, each in its own currency (USD, GBP, COP).
- **Net worth in one currency:** your share of joint items, debts subtracted, totals by country and by type. Life insurance is shown separately as a payout on death.
- **A family guide:** ordered first steps, then country by country: how to claim each item, who to call and where the papers are. It's printable.
- **Two passphrases, two roles:** you (the owner) can edit. Your next of kin gets a read-only view.
- **Reminders:** items not reviewed for 180 days and exchange rates older than 30 days are flagged.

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
- **Project pipeline:** `setup → baseline → parallel browsers → global-state teardown` keeps parallel tests isolated.
- **CI:** type-check, unit tests and a secret scan, then Chromium, Firefox and WebKit in parallel jobs. Reports are merged into one HTML report and published to GitHub Pages, with traces, screenshots and video on failure.

```bash
npm run test:unit      # 131 unit tests, about 2 seconds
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
npm run vault:demo          # creates a vault of fictional sample data
npm start                   # http://localhost:4310
```

Demo passphrases: owner `demo-owner-passphrase`, family `demo-family-passphrase`.

## Using it for real

```bash
npm run vault:new           # asks for your name and two passphrases
npm start
```

- Your vault is saved to `data/vault.kinfolio.json`. It is **ignored by Git** and CI fails if one is ever committed.
- **Back up that file** (for example to a USB stick in your fireproof box, or cloud storage). It's encrypted, but treat it as sensitive anyway.
- **Write the family passphrase down** and keep it with your will or with your lawyer. If both passphrases are lost, the data cannot be recovered. That's the point of the encryption.
- Store the last 4 digits of account numbers, never full numbers or passwords. The app rejects anything that looks like a full account number.
- The server only listens on `localhost`. It's a personal tool, not something to put on the internet.

## Exchange rates

When the owner signs in, Kinfolio fetches current USD→GBP and USD→COP rates from
[Frankfurter](https://frankfurter.dev): free, no API key, central-bank data (COP comes from Banco de la República).

- Sign-in waits at most 5 seconds for it. If the service is down or sends something odd, sign-in still works, your saved rates are kept, and **Settings** says what went wrong. The usual "rates are out of date" warning appears once they pass the age you set.
- Fetched rates only replace saved ones when they're for a later date, so rates you type in by hand aren't overwritten with older ones.
- **Settings → Update rates now** fetches again on demand. You can still type rates in yourself.
- Family sign-ins never fetch rates.

| Setting | Default | |
| --- | --- | --- |
| `KINFOLIO_RATES_URL` | `https://api.frankfurter.dev/v2/rates?base=USD&quotes=GBP,COP` | Any service that returns Frankfurter v2 rows or a `{ base, date, rates }` object, for example `https://open.er-api.com/v6/latest/USD` ([ExchangeRate-API](https://www.exchangerate-api.com/docs/free), which asks for a credit link). Set to `off` to turn automatic rates off. |
| `KINFOLIO_RATES_TIMEOUT_MS` | `5000` | How long sign-in waits for the rate service. |

The only thing sent to the rate service is that URL. No vault data ever leaves your computer.

## How the data is protected

The vault is encrypted with **AES-256-GCM** using a random data key. That key is wrapped twice, once with a key derived from each passphrase using **scrypt**. Either passphrase can open the vault, and which one opened it decides the role. The role is bound into the encryption, so relabelling a key slot doesn't turn the family passphrase into the owner's. Decrypted data is only held in memory while someone is signed in, and sessions expire after 15 minutes idle.

## Project layout

```
src/shared/    types, money maths, net-worth summary, validation (used by server and browser)
src/server/    encryption, vault storage, REST API, demo data
src/client/    the web app: plain TypeScript, no framework, no runtime dependencies
scripts/       create a demo vault or your real one
tests/         unit, api, e2e, page objects, fixtures, factories
docs/          data model and test strategy
```

The app has **no runtime dependencies**. It uses only Node's built-in modules, which keeps the attack surface small for something holding financial data.

## Disclaimer

Kinfolio helps your family *find* things. It isn't a will and isn't legal or financial advice. With assets in several countries, ask a lawyer whether you need a will in each jurisdiction.
