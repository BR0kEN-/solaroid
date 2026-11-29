import { Input, PvChangeOperations } from './schema.ts'

Deno.test('ingest input accepts optional utility meter values', () => {
  const parsed = Input.parse({
    today: {
      production: 1,
      export: { day: 1, night: 1 },
      consumption: { day: 3, night: 4 },
      import: { day: 5, night: 6 },
      losses: { day: 0.5, night: 0.25 },
      currency: { uahUsd: 40, uahEur: 45 },
    },
    thisMonth: {
      production: 10,
      export: { day: 12, night: 8 },
      consumption: { day: 30, night: 40 },
      import: { day: 50, night: 60 },
      losses: { day: 1.5, night: 1.25 },
      monetary: {
        import: { day: 4.32, night: 2.16 },
        export: { day: 6, night: 6, taxes: [['vat', 18], ['mil', 5]] },
      },
      utility: {
        month: '2026-05',
        import: { day: 51, night: 62 },
        export: { day: 7, night: 8 },
        records: {
          current: '2026-05-31 23:59',
          previous: '2026-04-30 23:59',
        },
      },
    },
  })

  if (parsed.thisMonth.utility?.export.night !== 8) {
    throw new Error('utility export night not parsed')
  }
  if (parsed.thisMonth.utility.month !== '2026-05') {
    throw new Error('utility month not parsed')
  }
  if (parsed.thisMonth.utility.records?.previous !== '2026-04-30 23:59') {
    throw new Error('utility record dates not parsed')
  }
  if (parsed.today.losses.day !== 0.5 || parsed.thisMonth.losses.night !== 1.25) {
    throw new Error('losses not parsed')
  }
})

Deno.test('ingest input accepts payload without utility meter values', () => {
  const parsed = Input.parse({
    today: {
      production: 1,
      export: 2,
      consumption: { day: 3, night: 4 },
      import: { day: 5, night: 6 },
      losses: { day: 0.5, night: 0.25 },
      currency: { uahUsd: 40, uahEur: 45 },
    },
    thisMonth: {
      production: 10,
      export: 20,
      consumption: { day: 30, night: 40 },
      import: { day: 50, night: 60 },
      losses: { day: 1.5, night: 1.25 },
      monetary: {
        import: { day: 4.32, night: 2.16 },
        export: { value: 6, taxes: [['vat', 18], ['mil', 5]] },
      },
    },
  })

  if (parsed.thisMonth.utility !== undefined) {
    throw new Error('utility should be optional')
  }
})

Deno.test('ingest input accepts centralized currency and no green tariff', () => {
  const parsed = Input.parse({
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

  if (parsed.today.currency !== undefined) throw new Error('currency should be optional')
  if (parsed.thisMonth.monetary.export !== undefined) throw new Error('export tariff should be optional')
})

Deno.test('ingest input treats empty addon tariff block as no green tariff', () => {
  const parsed = Input.parse({
    today: {
      production: 1,
      export: 2,
      consumption: { day: 3, night: 4 },
      import: { day: 5, night: 6 },
      losses: { day: 0.5, night: 0.25 },
      currency: {},
    },
    thisMonth: {
      production: 10,
      export: 20,
      consumption: { day: 30, night: 40 },
      import: { day: 50, night: 60 },
      losses: { day: 1.5, night: 1.25 },
      monetary: {
        import: { day: 4.32, night: 2.16 },
        export: { taxes: [] },
      },
    },
  })

  if (parsed.thisMonth.monetary.export !== undefined) throw new Error('empty export tariff not removed')
})

Deno.test('PV change schema accepts capacity reductions and full-field removals', () => {
  const field = {
    id: 'south', modules: 11, power: 4_510, azimuth: 180, slope: 30,
    elevation: 120, lat: 48.3, lng: 35, loss: 14, mounting: 'building',
  }
  const operations = PvChangeOperations.parse([
    { kind: 'decrease_field', field_id: 'south', modules_removed: 11, power_removed_w: 4_510 },
    { kind: 'remove_field', field },
  ])

  if (operations.length !== 2) throw new Error('damage operations not parsed')
  if (PvChangeOperations.safeParse([
    { kind: 'decrease_field', field_id: 'south', modules_removed: 0, power_removed_w: 4_510 },
  ]).success) throw new Error('zero module reduction should fail')
})
