import { describe, expect, it } from 'vitest'
import { calculateCommercialEndRecovery, calculatePayback as calculatePaybackFromSpendings, daysBetween, fullDurationBetween } from './payback'
import type { Currency } from './money'
import type { MonthRow, PlantSpending } from './types'

function month(electricitySavings: number, date = '2026-01-01', usdRate = 50): MonthRow {
  return {
    month: date,
    date: new Date(`${date}T00:00:00`),
    production: 0,
    exportDay: 0,
    exportNight: 0,
    importDay: 0,
    importNight: 0,
    consumedDay: 0,
    consumedNight: 0,
    consumedTotal: 0,
    importTotal: 0,
    balance: 0,
    exportPrice: 5,
    exportPriceDay: 5,
    exportPriceNight: 0,
    exportPersonalIncomeTax: 0,
    exportMilitary: 0,
    importPriceDay: 4,
    importPriceNight: 2,
    consumedPayment: 0,
    electricityPayment: 0,
    electricitySavings,
    usdRate,
    roiUsd: electricitySavings / usdRate,
    isCommercial: true,
  }
}

function dateKey(date: Date | null | undefined) {
  if (!date) return ''
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

interface LegacyPaybackInput {
  readonly rows: readonly MonthRow[]
  readonly investmentUsd: number
  readonly currency: Currency
  readonly launchUsdRate: number
  readonly launchDate?: Date
  readonly spendings?: readonly PlantSpending[]
  readonly spendingUsdRate?: (spending: PlantSpending) => number
  readonly today?: Date
}

function calculatePayback({
  rows,
  investmentUsd,
  currency,
  launchUsdRate,
  launchDate,
  spendings = [],
  spendingUsdRate,
  today,
}: LegacyPaybackInput) {
  const initialSpendings: readonly PlantSpending[] = investmentUsd > 0
    ? [{
      id: -1,
      date: launchDate ?? rows[0]?.date ?? new Date(0),
      type: 'initial',
      amountUsd: investmentUsd,
    }]
    : []

  return calculatePaybackFromSpendings({
    rows,
    currency,
    launchDate,
    spendings: [...initialSpendings, ...spendings],
    spendingUsdRate: (spending) => spending.type === 'initial'
      ? launchUsdRate
      : spendingUsdRate?.(spending) ?? launchUsdRate,
    today,
  })
}

describe('date durations', () => {
  it('calculates full months and days between dates', () => {
    expect(fullDurationBetween(new Date('2026-01-15T00:00:00'), new Date('2027-03-20T00:00:00'))).toEqual({ months: 14, days: 5 })
    expect(daysBetween(new Date('2026-01-01T10:00:00'), new Date('2026-01-03T09:00:00'))).toBe(2)
  })
})

describe('payback', () => {
  it('uses split initial payments with their own dates and rates', () => {
    const result = calculatePaybackFromSpendings({
      rows: [month(0, '2026-03-01', 50)],
      spendings: [
        { id: 1, date: new Date('2025-12-20T00:00:00'), type: 'initial', amountUsd: 100 },
        { id: 2, date: new Date('2026-02-10T00:00:00'), type: 'initial', amountUsd: 50 },
      ],
      spendingUsdRate: (spending) => spending.id === 1 ? 40 : 50,
      currency: 'UAH',
      launchDate: new Date('2026-03-01T00:00:00'),
    })

    expect(result?.investmentUsd).toBe(150)
    expect(result?.investment).toBe(6_500)
  })

  it('adds both spending types to payback while keeping monthly operational ROI unchanged', () => {
    const rows = [month(5_000, '2026-08-01', 50)]
    const result = calculatePayback({
      rows,
      investmentUsd: 100,
      spendings: [
        { id: 1, date: new Date('2026-08-20T00:00:00'), type: 'damage_replacement', amountUsd: 25 },
        { id: 2, date: new Date('2026-08-21T00:00:00'), type: 'improvement', amountUsd: 25 },
      ],
      spendingUsdRate: () => 50,
      currency: 'USD',
      launchUsdRate: 40,
      launchDate: new Date('2026-01-01T00:00:00'),
      today: new Date('2026-08-31T00:00:00'),
    })

    expect(rows[0].roiUsd).toBe(100)
    expect(result?.investmentUsd).toBe(150)
    expect(result?.investment).toBe(150)
    expect(result?.recovered).toBe(100)
    expect(result?.remaining).toBe(50)
    expect(result?.progress).toBeCloseTo(66.67, 2)
  })

  it('delays the commercial recovery forecast by the added spending', () => {
    const rows = [month(0, '2029-12-01')]
    const common = {
      rows,
      investmentUsd: 155,
      currency: 'UAH' as const,
      launchUsdRate: 100,
      launchDate: new Date('2029-12-01T00:00:00'),
      today: new Date('2029-12-01T00:00:00'),
    }
    const baselinePayback = calculatePayback(common)!
    const adjustedPayback = calculatePayback({
      ...common,
      spendings: [
        { id: 1, date: new Date('2029-12-15T00:00:00'), type: 'damage_replacement' as const, amountUsd: 10 },
      ],
      spendingUsdRate: () => 100,
    })!
    const projection = {
      monthlyKwh: Array.from({ length: 12 }, () => 3_000),
      dailyKwh: Array.from({ length: 12 }, () => 1),
    }
    const forecastInput = {
      rows,
      currency: 'UAH' as const,
      commercialDate: new Date('2029-12-01T00:00:00'),
      launchDate: new Date('2029-12-01T00:00:00'),
      endDate: new Date('2030-01-01T00:00:00'),
      projection,
    }
    const baseline = calculateCommercialEndRecovery({ ...forecastInput, payback: baselinePayback })
    const adjusted = calculateCommercialEndRecovery({ ...forecastInput, payback: adjustedPayback })

    expect(adjusted.roiDate!.getTime()).toBeGreaterThan(baseline.roiDate!.getTime())
  })

  it('uses each mode currency basis for recovered value and payback', () => {
    const rows = [month(1000, '2026-01-01', 40), month(3000, '2026-02-01', 60)]
    const common = {
      rows,
      investmentUsd: 200,
      launchUsdRate: 50,
      launchDate: new Date('2026-01-01T00:00:00'),
      today: new Date('2026-01-10T00:00:00'),
    }

    const uah = calculatePayback({ ...common, currency: 'UAH' })
    const usd = calculatePayback({ ...common, currency: 'USD' })

    expect(uah?.progress).toBe(40)
    expect(usd?.progress).toBe(37.5)
    expect(uah?.daysLeft).toBe(15)
    expect(usd?.daysLeft).toBe(17)
    expect(uah?.recovered).toBe(4000)
    expect(usd?.recovered).toBe(75)
    expect(uah?.remaining).toBe(6000)
    expect(usd?.remaining).toBe(125)
  })

  it('returns null without an investment and clamps completed payback', () => {
    expect(calculatePayback({ rows: [], investmentUsd: 0, currency: 'UAH', launchUsdRate: 40 })).toBeNull()

    const result = calculatePayback({
      rows: [month(12_000)],
      investmentUsd: 200,
      currency: 'UAH',
      launchUsdRate: 50,
      launchDate: new Date('2026-01-01T00:00:00'),
      today: new Date('2026-01-10T00:00:00'),
    })

    expect(result?.progress).toBe(100)
    expect(result?.remaining).toBe(0)
    expect(result?.daysLeft).toBe(0)
    expect(result?.payoffDuration).toEqual({ months: 0, days: 0 })
  })

  it('projects commercial end recovery from a completed commercial year template', () => {
    const rows = [
      { ...month(100, '2025-06-01'), production: 100 },
      { ...month(1_000, '2025-09-01'), production: 1_000 },
      { ...month(1_000, '2025-10-01'), production: 1_000 },
      { ...month(1_000, '2025-11-01'), production: 1_000 },
      { ...month(1_000, '2025-12-01'), production: 1_000 },
      { ...month(1_000, '2026-01-01'), production: 1_000 },
      { ...month(1_000, '2026-02-01'), production: 1_000 },
      { ...month(1_000, '2026-03-01'), production: 1_000 },
      { ...month(1_000, '2026-04-01'), production: 1_000 },
      { ...month(1_000, '2026-05-01'), production: 1_000 },
      { ...month(1_000, '2026-06-01'), production: 1_000 },
    ]
    const payback = calculatePayback({
      rows,
      investmentUsd: 10_000,
      currency: 'UAH',
      launchUsdRate: 100,
      launchDate: new Date('2025-06-28T00:00:00'),
      today: new Date('2026-06-20T00:00:00'),
    })

    expect(payback).not.toBeNull()

    const result = calculateCommercialEndRecovery({
      rows,
      payback: payback!,
      currency: 'UAH',
      commercialDate: new Date('2025-09-01T00:00:00'),
      launchDate: new Date('2025-06-28T00:00:00'),
      endDate: new Date('2030-01-01T00:00:00'),
      projection: {
        monthlyKwh: [3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000],
        dailyKwh: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
      },
      today: new Date('2026-07-01T00:00:00'),
    })

    expect(result.recovered).toBeCloseTo(255_472.22)
    expect(result.progress).toBeCloseTo(25.55)
    expect(result.details?.annualProduction).toEqual({
      kwh: 12_000,
      source: 'pvgis-adjusted',
      closedYearCount: 0,
    })
  })

  it('projects young plants from PVGIS when no closed years exist', () => {
    const rows = [
      { ...month(1_900, '2026-06-01'), production: 1_900 },
    ]
    const payback = calculatePayback({
      rows,
      investmentUsd: 10_000,
      currency: 'UAH',
      launchUsdRate: 100,
      launchDate: new Date('2026-06-01T00:00:00'),
      today: new Date('2026-06-20T00:00:00'),
    })

    expect(payback).not.toBeNull()

    const result = calculateCommercialEndRecovery({
      rows,
      payback: payback!,
      currency: 'UAH',
      commercialDate: new Date('2026-06-15T00:00:00'),
      launchDate: new Date('2026-06-01T00:00:00'),
      endDate: new Date('2030-01-01T00:00:00'),
      projection: {
        monthlyKwh: [3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000],
        dailyKwh: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
      },
      today: new Date('2026-07-01T00:00:00'),
    })

    expect(result.recovered).toBeCloseTo(306_972.22)
    expect(result.progress).toBeCloseTo(30.70)
    expect(result.details?.annualProduction).toEqual({
      kwh: 22_800,
      source: 'pvgis-adjusted',
      closedYearCount: 0,
    })
    expect(result.details?.annualConsumption.source).toBe('default-assumption')
    expect(dateKey(result.details?.commercialStartDate)).toBe('2026-06-01')
  })

  it('projects non-commercial recovery from self-consumption only', () => {
    const rows = [{
      ...month(0, '2026-12-01', 45.5),
      exportPrice: 0,
      exportPriceDay: 0,
      exportPriceNight: 0,
      isCommercial: false,
    }]
    const launchDate = new Date('2026-10-17T00:00:00')
    const payback = calculatePayback({
      rows,
      investmentUsd: 6_000,
      currency: 'UAH',
      launchUsdRate: 45.5,
      launchDate,
      today: new Date('2026-12-02T00:00:00'),
    })

    expect(payback).not.toBeNull()

    const result = calculateCommercialEndRecovery({
      rows,
      payback: payback!,
      currency: 'UAH',
      launchDate,
      endDate: new Date('2030-01-01T00:00:00'),
      projection: {
        monthlyKwh: Array.from({ length: 12 }, () => 1_000),
        dailyKwh: Array.from({ length: 12 }, () => 1),
      },
      today: new Date('2026-12-02T00:00:00'),
    })

    expect(result.roiDate).not.toBeNull()
    expect(result.details?.commercialStartDate).toBeUndefined()
    expect(result.details?.commercialEndDate).toBeUndefined()
    expect(result.details?.annualConsumption.totalValue).toBeGreaterThan(0)
    expect(result.details?.annualSurplus.value).toBe(0)
  })

  it('calculates annual commercial recovery as PVGIS surplus plus self-consumption savings', () => {
    const rows = [{ ...month(0, '2026-01-01'), exportPrice: 5.15, exportPriceDay: 5.15 }]
    const payback = calculatePayback({
      rows,
      investmentUsd: 10_000,
      currency: 'UAH',
      launchUsdRate: 100,
      launchDate: new Date('2026-01-01T00:00:00'),
      today: new Date('2026-01-01T00:00:00'),
    })

    expect(payback).not.toBeNull()

    const result = calculateCommercialEndRecovery({
      rows,
      payback: payback!,
      currency: 'UAH',
      commercialDate: new Date('2026-01-01T00:00:00'),
      launchDate: new Date('2026-01-01T00:00:00'),
      endDate: new Date('2027-01-01T00:00:00'),
      projection: {
        monthlyKwh: Array.from({ length: 12 }, () => 25_000 / 12),
        dailyKwh: Array.from({ length: 12 }, () => 1),
      },
      today: new Date('2026-01-01T00:00:00'),
    })

    expect(result.recovered).toBeCloseTo(97_866.67)
    expect(result.details?.annualProduction.kwh).toBeCloseTo(25_000)
    expect(result.details?.annualSurplus.kwh).toBeCloseTo(8_000)
  })

  it('uses all time data as annual production when plant is old enough', () => {
    const rows = Array.from({ length: 12 }, (_, index) => ({
      ...month(0, `2026-${String(index + 1).padStart(2, '0')}-01`),
      production: 1_000,
      consumedDay: 600,
      consumedNight: 400,
    }))
    const payback = calculatePayback({
      rows,
      investmentUsd: 10_000,
      currency: 'UAH',
      launchUsdRate: 100,
      launchDate: new Date('2026-01-01T00:00:00'),
      today: new Date('2027-01-01T00:00:00'),
    })

    expect(payback).not.toBeNull()

    const result = calculateCommercialEndRecovery({
      rows,
      payback: payback!,
      currency: 'UAH',
      commercialDate: new Date('2026-01-01T00:00:00'),
      launchDate: new Date('2026-01-01T00:00:00'),
      endDate: new Date('2030-01-01T00:00:00'),
      projection: null,
      today: new Date('2027-01-01T00:00:00'),
    })

    expect(result.details?.annualProduction.kwh).toBeCloseTo(12_000)
    expect(result.details?.annualProduction.source).toBe('all-time-data')
    expect(result.details?.annualProduction.closedYearCount).toBe(0)
    expect(result.details?.annualConsumption.dayKwh).toBe(7_200)
    expect(result.details?.annualConsumption.nightKwh).toBe(4_800)
    expect(result.details?.annualConsumption.source).toBe('all-time-data')
    expect(result.details?.annualSurplus.kwh).toBeCloseTo(0)
  })

  it('uses actual closed months and the full-month forecast for the current month', () => {
    const closed = Array.from({ length: 13 }, (_, index) => {
      const date = new Date(2025, 8 + index, 1)
      return {
        ...month(1_000, `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`),
        production: 1_000,
      }
    })
    const partial = { ...month(100, '2026-10-01'), production: 100 }
    const inflatedPartial = { ...partial, electricitySavings: 9_000, roiUsd: 180, production: 9_000 }
    const payback = calculatePayback({
      rows: [...closed, partial],
      investmentUsd: 1_000_000,
      currency: 'UAH',
      launchUsdRate: 1,
      launchDate: new Date('2025-09-01T00:00:00'),
      today: new Date('2026-10-03T00:00:00'),
    })!
    const common = {
      payback,
      currency: 'UAH' as const,
      commercialDate: new Date('2025-09-01T00:00:00'),
      launchDate: new Date('2025-09-01T00:00:00'),
      endDate: new Date('2026-11-01T00:00:00'),
      projection: {
        monthlyKwh: Array.from({ length: 12 }, () => 3_000),
        dailyKwh: Array.from({ length: 12 }, () => 1),
      },
      currentMonthForecast: {
        date: new Date('2026-10-01T00:00:00'),
        recovery: 2_000,
      },
      today: new Date('2026-10-03T00:00:00'),
    }

    const result = calculateCommercialEndRecovery({ ...common, rows: [...closed, partial] })
    const changedRawSnapshot = calculateCommercialEndRecovery({ ...common, rows: [...closed, inflatedPartial] })

    expect(result.recovered).toBe(15_000)
    expect(changedRawSnapshot.recovered).toBe(15_000)
    expect(changedRawSnapshot.details?.annualProduction).toEqual(result.details?.annualProduction)
    expect(result.details?.annualProduction.source).toBe('pvgis-adjusted')
  })

  it('annualizes all time data from the plant launch date', () => {
    const rows = Array.from({ length: 13 }, (_, index) => {
      const date = new Date(2025, 5 + index, 1)
      return {
        ...month(0, `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`),
        production: 1_000,
        consumedDay: 600,
        consumedNight: 400,
      }
    })
    const payback = calculatePayback({
      rows,
      investmentUsd: 10_000,
      currency: 'UAH',
      launchUsdRate: 100,
      launchDate: new Date('2025-06-28T00:00:00'),
      today: new Date('2026-07-01T00:00:00'),
    })

    expect(payback).not.toBeNull()

    const result = calculateCommercialEndRecovery({
      rows,
      payback: payback!,
      currency: 'UAH',
      commercialDate: new Date('2025-09-01T00:00:00'),
      launchDate: new Date('2025-06-28T00:00:00'),
      endDate: new Date('2030-01-01T00:00:00'),
      projection: {
        monthlyKwh: Array.from({ length: 12 }, () => 3_000),
        dailyKwh: Array.from({ length: 12 }, () => 1),
      },
      today: new Date('2026-07-01T00:00:00'),
    })

    expect(result.details?.annualProduction.kwh).toBeCloseTo(36_000 * (13_000 / 36_300))
    expect(result.details?.annualProduction.source).toBe('pvgis-adjusted')
    expect(result.details?.annualProduction.closedYearCount).toBe(0)
    expect(result.details?.annualConsumption.dayKwh).toBeCloseTo((7_800 / 368) * 365)
    expect(result.details?.annualConsumption.nightKwh).toBeCloseTo((5_200 / 368) * 365)
    expect(result.details?.annualConsumption.source).toBe('all-time-data')
  })

  it('uses self-consumption and zero export payout after the commercial period', () => {
    const rows = [month(0, '2029-12-01')]
    const payback = calculatePayback({
      rows,
      investmentUsd: 155,
      currency: 'UAH',
      launchUsdRate: 100,
      launchDate: new Date('2029-12-01T00:00:00'),
      today: new Date('2029-12-01T00:00:00'),
    })

    expect(payback).not.toBeNull()

    const result = calculateCommercialEndRecovery({
      rows,
      payback: payback!,
      currency: 'UAH',
      commercialDate: new Date('2029-12-01T00:00:00'),
      launchDate: new Date('2029-12-01T00:00:00'),
      endDate: new Date('2030-01-01T00:00:00'),
      projection: {
        monthlyKwh: [3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000, 3_000],
        dailyKwh: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
      },
    })

    expect(result.recovered).toBeCloseTo(12_638.89)
    expect(result.roiPhase).toBe('post-commercial')
    expect(dateKey(result.roiDate)).toBe('2030-01-20')
  })

  it('applies a tariff override to its exact month without leaking forward', () => {
    const rows = [month(0, '2026-01-01')]
    const payback = calculatePayback({
      rows,
      investmentUsd: 1_000_000,
      currency: 'UAH',
      launchUsdRate: 1,
      launchDate: new Date('2026-01-01T00:00:00'),
      today: new Date('2026-01-01T00:00:00'),
    })
    const common = {
      rows,
      payback: payback!,
      currency: 'UAH' as const,
      commercialDate: new Date('2026-01-01T00:00:00'),
      launchDate: new Date('2026-01-01T00:00:00'),
      endDate: new Date('2026-03-01T00:00:00'),
      projection: {
        monthlyKwh: Array.from({ length: 12 }, () => 2_000),
        dailyKwh: Array.from({ length: 12 }, () => 1),
      },
      today: new Date('2026-01-01T00:00:00'),
    }
    const baseline = calculateCommercialEndRecovery(common)
    const adjusted = calculateCommercialEndRecovery({
      ...common,
      tariffOverrides: new Map([[
        '2026-01',
        {
          tariff: {
            importDay: 4,
            importNight: 2,
            export: 10,
            exportNight: 0,
            exportTaxes: [],
          },
          usdRate: 50,
        },
      ]]),
    })

    expect(adjusted.recovered - baseline.recovered).toBeCloseTo((7_000 / 12) * 5)
  })

  it('uses an exact-month USD rate override without leaking it forward', () => {
    const rows = [month(0, '2026-01-01', 50)]
    const payback = calculatePayback({
      rows,
      investmentUsd: 1_000_000,
      currency: 'USD',
      launchUsdRate: 50,
      launchDate: new Date('2026-01-01T00:00:00'),
      today: new Date('2026-01-01T00:00:00'),
    })
    const common = {
      rows,
      payback: payback!,
      currency: 'USD' as const,
      commercialDate: new Date('2026-01-01T00:00:00'),
      launchDate: new Date('2026-01-01T00:00:00'),
      endDate: new Date('2026-03-01T00:00:00'),
      projection: {
        monthlyKwh: Array.from({ length: 12 }, () => 2_000),
        dailyKwh: Array.from({ length: 12 }, () => 1),
      },
      today: new Date('2026-01-01T00:00:00'),
    }
    const baseline = calculateCommercialEndRecovery(common)
    const adjusted = calculateCommercialEndRecovery({
      ...common,
      tariffOverrides: new Map([[
        '2026-01',
        {
          tariff: {
            importDay: 4,
            importNight: 2,
            export: 5,
            exportNight: 0,
            exportTaxes: [],
          },
          usdRate: 100,
        },
      ]]),
    })

    const overriddenMonthRecoveryUah = (7_000 / 12) * 5
      + (17_000 / 12) * ((2 / 3) * 4 + (1 / 3) * 2)
    expect(baseline.recovered - adjusted.recovered).toBeCloseTo(overriddenMonthRecoveryUah / 100)
  })
})
