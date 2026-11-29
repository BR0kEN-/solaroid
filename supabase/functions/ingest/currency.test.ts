import { deepStrictEqual, strictEqual } from 'node:assert/strict'
import { CurrencyRates } from './currency.ts'

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

class FakeStore implements Solaroid.Supabase.Currency.Storage {
  latest?: Solaroid.Supabase.Currency.Record
  upserted?: Solaroid.Supabase.Currency.UpsertRecord
  lookupError?: Error
  upsertError?: Error

  getLatestCurrencyRates(): Promise<Solaroid.Supabase.Currency.Record | undefined> {
    if (this.lookupError) return Promise.reject(this.lookupError)
    return Promise.resolve(this.latest)
  }

  upsertCurrencyRates(record: Solaroid.Supabase.Currency.UpsertRecord): Promise<void> {
    if (this.upsertError) return Promise.reject(this.upsertError)
    this.upserted = record
    return Promise.resolve()
  }
}

Deno.test('currency rates use fresh current-day cache', async () => {
  const store = new FakeStore()
  store.latest = {
    date: '2026-11-29',
    updated_at: '2026-11-29T09:30:00.000Z',
    uah_usd_rate: 42.1,
    uah_eur_rate: 48.2,
  }
  let fetched = false

  const rates = await new CurrencyRates({
    store,
    now: new Date('2026-11-29T10:00:00.000Z'),
    fetcher: () => {
      fetched = true
      return Promise.resolve(response({}))
    },
  }).resolve()

  deepStrictEqual(rates, { uahUsd: 42.1, uahEur: 48.2 })
  strictEqual(fetched, false)
  strictEqual(store.upserted, undefined)
})

Deno.test('currency rates refresh stale cache with Cloudflare Access', async () => {
  const store = new FakeStore()
  store.latest = {
    date: '2026-11-29',
    updated_at: '2026-11-29T09:00:00.000Z',
    uah_usd_rate: 42.1,
    uah_eur_rate: 48.2,
  }
  let requestedUrl = ''
  let requestedHeaders: Headers | undefined

  const rates = await new CurrencyRates({
    store,
    now: new Date('2026-11-29T10:00:00.000Z'),
    fetcher: (url, init) => {
      requestedUrl = String(url)
      requestedHeaders = new Headers(init?.headers)
      return Promise.resolve(response({
        usd: { sell: '42.75' },
        eur: { sell: 49.25 },
      }))
    },
  }).resolve()

  strictEqual(requestedUrl, 'https://example.test/webhook/cer')
  strictEqual(requestedHeaders?.get('CF-Access-Client-Id'), 'test-client-id')
  strictEqual(requestedHeaders?.get('CF-Access-Client-Secret'), 'test-client-secret')
  deepStrictEqual(rates, { uahUsd: 42.75, uahEur: 49.25 })
  deepStrictEqual(store.upserted, {
    date: '2026-11-29',
    uah_usd_rate: 42.75,
    uah_eur_rate: 49.25,
  })
})

Deno.test('currency source failure uses previous valid cache', async () => {
  const store = new FakeStore()
  store.latest = {
    date: '2026-11-28',
    updated_at: '2026-11-28T10:00:00.000Z',
    uah_usd_rate: 41.5,
    uah_eur_rate: 47.5,
  }

  const rates = await new CurrencyRates({
    store,
    now: new Date('2026-11-29T10:00:00.000Z'),
    fetcher: () => Promise.resolve(response({}, 502)),
  }).resolve({ uahUsd: 99, uahEur: 100 })

  deepStrictEqual(rates, { uahUsd: 41.5, uahEur: 47.5 })
  strictEqual(store.upserted, undefined)
})

Deno.test('currency source failure without cache uses positive addon fallback', async () => {
  const store = new FakeStore()

  const rates = await new CurrencyRates({
    store,
    now: new Date('2026-11-29T10:00:00.000Z'),
    fetcher: () => Promise.resolve(response({ usd: {}, eur: {} })),
  }).resolve({ uahUsd: 42, uahEur: 0 })

  deepStrictEqual(rates, { uahUsd: 42, uahEur: 0 })
})

Deno.test('currency cache write failure still uses fetched rates', async () => {
  const store = new FakeStore()
  store.upsertError = new Error('cache unavailable')

  const rates = await new CurrencyRates({
    store,
    now: new Date('2026-11-29T10:00:00.000Z'),
    fetcher: () => Promise.resolve(response({
      usd: { sell: 42 },
      eur: { sell: 48 },
    })),
  }).resolve()

  deepStrictEqual(rates, { uahUsd: 42, uahEur: 48 })
})
