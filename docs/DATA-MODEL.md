# Data model

HeirFolder records **what you own, what you owe, who to call and where the papers are**, across the US, the UK and Colombia. Every field is there because a next of kin would need it. The types live in [`src/shared/types.ts`](../src/shared/types.ts) and the rules in [`src/shared/validation.ts`](../src/shared/validation.ts).

## Design principles

1. **Written for the reader, not the owner.** Every item has a plain-language name and a "How to claim" field. A balance alone doesn't tell your family what to do.
2. **Money is never a float.** Amounts are whole numbers of ISO 4217 minor units (cents, pence, centavos; whole yen; thousandths of a Kuwaiti dinar). Exchange rates are decimal strings. Conversion uses integer maths and rounds half away from zero.
3. **Each item stays in its own currency.** A Colombian apartment is stored in COP. Totals are converted to your reporting currency when they're displayed, so you can change the reporting currency or update rates without touching any record.
4. **Store pointers, not secrets.** References are limited to the last 4 digits (the app rejects anything that looks like a full account number). Passwords don't belong here at all. Say *where* to find them instead.
5. **Records go stale.** Every item has a "last reviewed" date, and the overview flags anything older than your review interval (180 days by default).

## Assets and debts

One list holds both. The category decides whether an item adds to or subtracts from net worth.

| Field | Example | Why it's there |
|---|---|---|
| `name` | Medellín apartment | Something your family will recognise |
| `category` | `property` | Assets: bank account, savings, investment, pension, property, life insurance, vehicle, business interest, other. Debts: mortgage, loan, credit card |
| `country` | `CO` | Any ISO 3166-1 alpha-2 code, except that the United Kingdom is `UK` (see `src/shared/world.ts`). Decides which legal process applies |
| `institution` | Oficina de Registro… | Bank, provider, insurer or registry |
| `currency` | `COP` | Any current ISO 4217 code. Usually the local currency, but not always (e.g. a USD account in the UK) |
| `valueMinor` | `65000000000` | COP 650,000,000.00 in centavos. For debts, the amount owed. For life insurance, the death benefit |
| `valuedOn` | 2026-11-15 | When the value was last checked |
| `ownership` | `sole` / `joint` / `trust` / `company` | Decides who inherits and how |
| `ownershipPercent` | 50 | Your share. A joint account counts at 50% toward your net worth |
| `coOwners` | Spouse | Required for joint and trust ownership |
| `reference` | ending 4821 | Enough to identify the account, and no more |
| `address` | El Poblado, Medellín | For property, vehicles and businesses |
| `beneficiaries` | Spouse (primary) | Pensions, insurance and payable-on-death accounts often bypass the will |
| `howToClaim` | Sucesión through the notary… | The step-by-step your family will actually follow |
| `contactIds` | → Contacts | Who to call about this item |
| `documentIds` | → Documents | Papers that prove or explain it |
| `securedAgainstId` | → the flat | Links a mortgage or loan to the asset it's secured on |
| `status` | `active` / `closed` | Closed items stay for history but leave the totals |
| `lastReviewedOn` | 2026-11-15 | Drives the "needs review" reminder |

**Life insurance** is a deliberate special case: it's recorded like any other item but reported separately as a *payout on death*. It isn't counted in net worth, because it's worth nothing while you're alive.

## Contacts

`name`, `role` (lawyer, accountant, financial adviser, executor, bank, pension provider, insurer, property manager, employer, family, other), `organisation`, `country`, `phone` (with country code), `email`, `languages` (the Colombian notary may only speak Spanish), `notes`. A contact needs at least a phone number or an email.

## Documents

`title`, `type` (will, power of attorney, deed, policy, statement, identity, marriage certificate, tax return, other), `country`, `location` (where the *original* is kept), `needsApostille` (documents used across borders, such as a UK death certificate for a Colombian sucesión, usually need an apostille and a certified translation), `notes`.

## Family guide steps

An ordered list of first things to do (`order`, `title`, `detail`, optional `contactId`). This is the first thing your family sees when they sign in.

## Settings and exchange rates

- `ownerName`, `reportingCurrency`, `numberStyle` (`dot` 1,234.56, `comma` 1.234,56 or `space` 1 234,56; missing means `dot`; used for showing, typing and importing amounts, never for exchange rates), `reviewIntervalDays` (default 180), `rateMaxAgeDays` (default 30).
- `rates`: how many units of each currency you use one US dollar buys (USD is always `"1"`), plus the date the rates were taken. An item whose currency has no rate is left out of totals, and the overview names it, until a rate is added. Totals can only be switched to a currency that has a rate. Totals are flagged when rates are older than `rateMaxAgeDays`.
- Rates are fetched automatically when the owner signs in (see the README). Fetched rates are rounded half away from zero to 6 decimal places, and `asOf` is the service's own date for them (the oldest, if currencies were published on different days). Only the currencies the vault uses are asked for. They replace the saved rates only when `asOf` is later; a currency with no saved rate gets the fetched one whatever the date; and rates for currencies the service didn't send are kept.

## Referential rules

- A contact, document or asset can't be deleted while something links to it (the API returns HTTP 409 with an explanation). This stops the guide from pointing at something that no longer exists.
- An item can't be secured against itself, or against an asset that doesn't exist.
