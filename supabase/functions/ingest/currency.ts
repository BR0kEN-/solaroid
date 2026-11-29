import { API_HEADERS, API_URL } from './config.ts'
import { CurrencyRates as CurrencyRatesSchema } from './schema.ts'
import { dateUtil } from './utils/date.ts'

const CURRENCY_API_URL = new URL(`${API_URL.replace(/\/$/, '')}/cer`)
const REFRESH_INTERVAL_MS = 50 * 60 * 1000

interface Config {
  readonly store: Solaroid.Supabase.Currency.Storage
  readonly now?: Date
  readonly fetcher?: typeof fetch
}

function positiveOrZero(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function cachedRates(record: Solaroid.Supabase.Currency.Record): Solaroid.Supabase.Currency.Rates {
  return {
    uahUsd: record.uah_usd_rate,
    uahEur: record.uah_eur_rate,
  }
}

class CurrencyRates {
  protected readonly config!: Required<Config>

  constructor(options: Config) {
    this.config = {
      ...options,
      now: options.now ?? new Date(),
      fetcher: options.fetcher ?? fetch,
    }
  }

  public async resolve(
    fallback: Partial<Solaroid.Supabase.Currency.Rates> = {},
  ): Promise<Solaroid.Supabase.Currency.Rates> {
    let cached: Solaroid.Supabase.Currency.Record | undefined

    try {
      cached = await this.config.store.getLatestCurrencyRates()
    } catch (error) {
      console.error('Currency rate cache lookup failed', error)
    }

    if (cached && this.isFresh(cached)) {
      return cachedRates(cached)
    }

    try {
      const rates = await this.fetchRates()
      const record = {
        date: dateUtil.format.ymd(this.config.now),
        uah_usd_rate: rates.uahUsd,
        uah_eur_rate: rates.uahEur,
      }

      try {
        await this.config.store.upsertCurrencyRates(record)
      } catch (error) {
        console.error('Currency rate cache upsert failed', error)
      }

      return rates
    } catch (error) {
      console.error('Currency rate refresh failed', error)
    }

    if (cached) {
      return cachedRates(cached)
    }

    return {
      uahUsd: positiveOrZero(fallback.uahUsd),
      uahEur: positiveOrZero(fallback.uahEur),
    }
  }

  protected isFresh(record: Solaroid.Supabase.Currency.Record): boolean {
    if (record.date !== dateUtil.format.ymd(this.config.now)) return false

    const timestamp = new Date(record.updated_at).getTime()

    return Number.isFinite(timestamp) && this.config.now.getTime() - timestamp < REFRESH_INTERVAL_MS
  }

  protected async fetchRates(): Promise<Solaroid.Supabase.Currency.Rates> {
    const response = await this.config.fetcher(CURRENCY_API_URL, {
      headers: API_HEADERS,
      signal: AbortSignal.timeout(15_000),
    })

    if (!response.ok) {
      throw new Error(`Currency rate fetch failed: ${response.status}`)
    }

    const value = CurrencyRatesSchema.parse(await response.json())

    return {
      uahUsd: value.usd.sell,
      uahEur: value.eur.sell,
    }
  }
}

export {
  CurrencyRates,
}
