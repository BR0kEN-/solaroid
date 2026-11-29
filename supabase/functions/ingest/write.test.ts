import { deepStrictEqual } from 'node:assert/strict'
import { Input } from './schema.ts'
import { getRows } from './write.ts'

const token: Solaroid.Supabase.Access.Token = {
  id: 'token',
  kind: 'ingest',
  plant_id: 'plant',
  reads: {},
}

Deno.test('missing green tariff writes complete zero-valued tariff row', () => {
  const input = Input.parse({
    today: {
      production: 1,
      export: 2,
      consumption: { day: 3, night: 4 },
      import: { day: 5, night: 6 },
      losses: { day: 0.5, night: 0.25 },
    },
    thisMonth: {
      production: 10,
      export: 20,
      consumption: { day: 30, night: 40 },
      import: { day: 50, night: 60 },
      losses: { day: 1.5, night: 1.25 },
      monetary: {
        import: { day: 4.32, night: 2.16 },
      },
    },
  })

  const rows = getRows(input, token, { uahUsd: 42.5, uahEur: 48.5 })

  deepStrictEqual(
    {
      day: rows.tariff.price_export_day,
      night: rows.tariff.price_export_night,
      taxes: rows.tariff.export_taxes,
    },
    { day: 0, night: 0, taxes: [] },
  )
  deepStrictEqual(
    { usd: rows.day.uah_usd_rate, eur: rows.day.uah_eur_rate },
    { usd: 42.5, eur: 48.5 },
  )
})
