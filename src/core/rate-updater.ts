import { fetchUsdRates, RateFetchError, type FetchRatesOptions } from './rate-feed.js';
import type { ExchangeRates, RateUpdateStatus } from '../shared/types.js';

export interface RateUpdaterOptions extends FetchRatesOptions {
  /** The rate service URL, or null when automatic rates are turned off. */
  url: string | null;
  getRates: () => ExchangeRates;
  saveRates: (rates: ExchangeRates) => void | Promise<void>;
  /** Today's date as YYYY-MM-DD (the app's clock, so tests can freeze it). */
  today: () => string;
  /** The current time, for "checked at". Injectable for tests. */
  now?: () => Date;
}

/**
 * Keeps the vault's exchange rates current. Called when the owner signs in.
 *
 * It never throws: if the service is down, slow or sends something odd, the saved rates are kept,
 * the status says what went wrong, and the usual "rates are out of date" warning takes over once
 * they pass the configured age. Fetched rates only replace saved ones when they are for a later
 * date, so rates you typed in by hand aren't overwritten by older ones.
 */
export class RateUpdater {
  private current: RateUpdateStatus;
  private inFlight: Promise<RateUpdateStatus> | null = null;
  private readonly source: string | null;

  constructor(private readonly options: RateUpdaterOptions) {
    this.source = options.url ? hostOf(options.url) : null;
    this.current = options.url
      ? { state: 'never', checkedAt: null, source: this.source, message: 'Rates will be updated the next time you sign in.' }
      : { state: 'off', checkedAt: null, source: null, message: 'Automatic exchange rates are turned off.' };
  }

  status(): RateUpdateStatus {
    return this.current;
  }

  /** Fetch rates now. Concurrent calls share one request. */
  update(): Promise<RateUpdateStatus> {
    if (!this.options.url) return Promise.resolve(this.current);
    this.inFlight ??= this.run(this.options.url).finally(() => (this.inFlight = null));
    return this.inFlight;
  }

  private async run(url: string): Promise<RateUpdateStatus> {
    const { getRates, saveRates, today, now = () => new Date(), timeoutMs, fetchImpl } = this.options;
    const finish = (state: RateUpdateStatus['state'], message: string) =>
      (this.current = { state, checkedAt: now().toISOString(), source: this.source, message });
    try {
      const fetched = await fetchUsdRates(url, { timeoutMs, fetchImpl });
      if (fetched.asOf > today()) {
        throw new RateFetchError(`The rate service sent rates dated ${fetched.asOf}, which is in the future`);
      }
      const saved = getRates();
      if (fetched.asOf <= saved.asOf) {
        return finish('current', `Checked ${this.source}: no newer rates than the ones from ${saved.asOf}.`);
      }
      // Keep rates for currencies the service didn't send (ones typed in by hand), so an update
      // never drops a currency you use.
      await saveRates({ asOf: fetched.asOf, usdTo: { ...saved.usdTo, ...fetched.usdTo } });
      return finish('updated', `Updated from ${this.source} with rates from ${fetched.asOf}.`);
    } catch (err) {
      const reason = err instanceof RateFetchError ? err.message : 'Something went wrong while fetching rates';
      let kept = 'Your saved rates are still in use.';
      try {
        kept = `Your saved rates from ${getRates().asOf} are still in use.`;
      } catch {
        // The vault was locked mid-fetch; the generic wording will do.
      }
      return finish('failed', `Couldn't update rates: ${reason}. ${kept}`);
    }
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
