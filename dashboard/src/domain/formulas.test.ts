import { describe, expect, it } from 'vitest'
import {
  balance,
  avoidedImportCost,
  capacityAdjustedProductionSurplus,
  capacityDeltaPct,
  commercialBalance,
  consumedPrice,
  consumedTotal,
  dateWeightedProjectionCapacity,
  expectedProductionForDay,
  expectedProductionForMonth,
  expectedProductionForRow,
  electricHeatingSeasonThreshold,
  exportPayout,
  exportTaxRate,
  greenTariffReceiptReconciliation,
  grossExportPayout,
  importCostBreakdown,
  importTotal,
  investmentUsdRateForDate,
  monthlyPaceEstimate,
  netExportPrice,
  netExportNightPrice,
  normalizedProductionPerformance,
  payment,
  projectionCapacityRangeForRow,
  productionProjectionPeriodAt,
  productionProjectionTransitionsForSpending,
  projectConsumptionWithoutPlant,
  projectedMonthTariff,
  projectSolarSelfConsumption,
  productionYieldKwhPerKwp,
  reconciliationValue,
  repriceMonthRow,
  savings,
  selfConsumed,
  selfConsumptionSavings,
  solarCoveragePercent,
  spendingUsdInMonth,
  totalInvestmentMoney,
  totalInvestmentUsd,
  weightedImportPrice,
} from './formulas'
import type { EnergySnapshot, GreenTariffReport, MonthRow, MonthTariffScenario, PlantSpending, ProductionProjection, Tariff } from './types'

const tariff: Tariff = {
  importDay: 4.32,
  importNight: 2.16,
  export: 6,
  exportNight: 0,
  exportTaxes: [
    ['vat', 20],
    ['mil', 5],
  ],
}

const row: EnergySnapshot = {
  production: 100,
  exportDay: 30,
  exportNight: 0,
  importDay: 20,
  importNight: 10,
  consumedDay: 80,
  consumedNight: 20,
}

const electricHeatingTariff: Tariff = {
  ...tariff,
  importDay: 2.64,
  importNight: 1.32,
  electricHeatingThresholdKwh: 2000,
}

const spendings: readonly PlantSpending[] = [
  { id: 0, date: new Date('2025-06-28T00:00:00'), type: 'initial', amountUsd: 10_000 },
  { id: 1, date: new Date('2026-08-20T00:00:00'), type: 'damage_replacement', amountUsd: 2_000 },
  { id: 2, date: new Date('2026-10-01T00:00:00'), type: 'improvement', amountUsd: 500 },
]

describe('projected self-consumption', () => {
  it('preserves measured day/night onsite-use ratios rather than valuing all consumption', () => {
    const solar = projectSolarSelfConsumption(100, 80, 20, [row])
    expect(solar.dayKwh).toBeCloseTo(60)
    expect(solar.nightKwh).toBeCloseTo(10)
    expect(solar.totalKwh).toBeCloseTo(70)
    expect(solar.source).toBe('history')
    expect(avoidedImportCost(80, 20, solar, tariff)).toBeCloseTo(280.8)
  })

  it('bounds onsite use by generation, exports, and each consumption zone', () => {
    const exported = projectSolarSelfConsumption(100, 80, 20, [{ ...row, exportDay: 99 }])
    expect(exported.totalKwh).toBeCloseTo(1)
    const capped = projectSolarSelfConsumption(1_000, 5, 5, [row])
    expect(capped.dayKwh).toBe(5)
    expect(capped.nightKwh).toBe(5)
    expect(capped.totalKwh).toBe(10)
    expect(projectSolarSelfConsumption(0, 80, 20, [row]).totalKwh).toBe(0)
    expect(projectSolarSelfConsumption(100, 0, 0, [row]).totalKwh).toBe(0)
  })

  it('does not invent onsite use when measured generation is fully exported', () => {
    const solar = projectSolarSelfConsumption(100, 80, 20, [{ ...row, exportDay: 100, importDay: 80, importNight: 20 }])
    expect(solar.totalKwh).toBe(0)
    expect(solar.source).toBe('history')
  })

  it('keeps export-only months with zero consumption in the production denominator', () => {
    const exportOnly = { ...row, consumedDay: 0, consumedNight: 0, importDay: 0, importNight: 0, exportDay: 100 }
    const solar = projectSolarSelfConsumption(100, 80, 20, [row, exportOnly])
    expect(solar.dayKwh).toBeCloseTo(30)
    expect(solar.nightKwh).toBeCloseTo(5)
    expect(solar.totalKwh).toBeCloseTo(35)
    expect(solar.source).toBe('history')
  })

  it('treats recorded zero consumption as measured zero onsite use, not missing history', () => {
    const exportOnly = { ...row, consumedDay: 0, consumedNight: 0, importDay: 0, importNight: 0, exportDay: 100 }
    const solar = projectSolarSelfConsumption(100, 80, 20, [exportOnly])
    expect(solar.totalKwh).toBe(0)
    expect(solar.source).toBe('history')
  })

  it('labels missing history as an upper bound and caps it by available production', () => {
    const solar = projectSolarSelfConsumption(10, 100, 50, [])
    expect(solar.totalKwh).toBeCloseTo(10)
    expect(solar.source).toBe('upper-bound')
    expect(avoidedImportCost(100, 50, solar, { ...tariff, importDay: 4, importNight: 2 })).toBeCloseTo(100 / 3)
  })

  it('values avoided import using both bills across the heating threshold', () => {
    const solar = projectSolarSelfConsumption(500, 2_500, 0, [])
    expect(avoidedImportCost(2_500, 0, solar, electricHeatingTariff)).toBeCloseTo(500 * 4.32)
  })
})

describe('projected heating season', () => {
  it('keeps October-April eligibility independent of the source tariff month', () => {
    expect(electricHeatingSeasonThreshold(new Date(2027, 3, 1), 2_000)).toBe(2_000)
    expect(electricHeatingSeasonThreshold(new Date(2027, 4, 1), 2_000)).toBeUndefined()
    expect(electricHeatingSeasonThreshold(new Date(2027, 8, 1), 2_000)).toBeUndefined()
    expect(electricHeatingSeasonThreshold(new Date(2027, 9, 1), 2_000)).toBe(2_000)
    const summer = projectedMonthTariff(electricHeatingTariff, new Date(2027, 4, 1), 2_000)
    expect(summer.importDay).toBeCloseTo(4.32)
    expect(summer.importNight).toBeCloseTo(2.16)
    expect(summer.electricHeatingThresholdKwh).toBeUndefined()
    const winter = projectedMonthTariff(summer, new Date(2027, 9, 1), 2_000)
    expect(winter.importDay).toBeCloseTo(2.64)
    expect(winter.importNight).toBeCloseTo(1.32)
    expect(winter.electricHeatingThresholdKwh).toBe(2_000)
  })

  it('does not discount ordinary plants', () => {
    expect(projectedMonthTariff(tariff, new Date(2027, 0, 1))).toEqual(tariff)
  })
})

describe('plant investment', () => {
  it('adds spendings only from their month onward', () => {
    expect(totalInvestmentUsd(spendings, new Date('2026-07-01T00:00:00'))).toBe(10_000)
    expect(totalInvestmentUsd(spendings, new Date('2026-08-01T00:00:00'))).toBe(12_000)
    expect(totalInvestmentUsd(spendings)).toBe(12_500)
    expect(spendingUsdInMonth(spendings, new Date('2026-08-01T00:00:00'))).toBe(2_000)
  })

  it('converts every dated spending with its own rate', () => {
    const result = totalInvestmentMoney({
      spendings,
      currency: 'UAH',
      spendingUsdRate: (spending) => spending.id === 0 ? 40 : spending.id === 1 ? 42 : 44,
    })

    expect(result).toBe(506_000)
  })

  it('uses a matching What-if rate and otherwise falls back to the latest positive rate', () => {
    const rows = [
      { date: new Date('2026-08-01T00:00:00'), usdRate: 50 },
      { date: new Date('2026-07-01T00:00:00'), usdRate: 40 },
    ]

    expect(investmentUsdRateForDate(spendings[0].date, rows)).toBe(50)
    expect(investmentUsdRateForDate(new Date('2026-09-01T00:00:00'), rows)).toBe(50)
    expect(investmentUsdRateForDate(new Date('2026-09-01T00:00:00'), [], 43)).toBe(43)
  })
})

describe('energy totals', () => {
  it('estimates a full month from the fractional calendar day', () => {
    const month = new Date(2026, 10, 1)
    const asOf = new Date(2026, 10, 16, 14, 24)

    expect(monthlyPaceEstimate(764.7, month, asOf)).toBeCloseTo((764.7 / 15.6) * 30)
    expect(monthlyPaceEstimate(10, month, new Date(2026, 10, 1, 6))).toBeCloseTo(300)
    expect(monthlyPaceEstimate(15, month, new Date(2026, 10, 2, 12))).toBeCloseTo(300)
    expect(monthlyPaceEstimate(764.7, new Date(2026, 9, 1), asOf)).toBeUndefined()
  })

  it('calculates consumption, import, and grid balance', () => {
    expect(consumedTotal(row)).toBe(100)
    expect(importTotal(row)).toBe(30)
    expect(balance(row)).toBe(0)
    expect(commercialBalance(row, true)).toBe(0)
    expect(commercialBalance(row, false)).toBe(30)
    expect(solarCoveragePercent(100, 30)).toBe(70)
    expect(solarCoveragePercent(0, 30)).toBe(0)
  })

  it('projects no-plant consumption by removing inverter losses proportionally', () => {
    const projection = projectConsumptionWithoutPlant(80, 20, 10, tariff)

    expect(projection.lossesDay).toBe(8)
    expect(projection.lossesNight).toBe(2)
    expect(projection.projectedDay).toBe(72)
    expect(projection.projectedNight).toBe(18)
    expect(projection.projectedTotal).toBe(90)
    expect(projection.dayCost).toBeCloseTo(311.04)
    expect(projection.nightCost).toBeCloseTo(38.88)
    expect(projection.totalCost).toBeCloseTo(349.92)
  })

  it('never projects negative consumption when losses exceed consumption', () => {
    const projection = projectConsumptionWithoutPlant(4, 6, 20, tariff)

    expect(projection.lossesTotal).toBe(10)
    expect(projection.projectedDay).toBe(0)
    expect(projection.projectedNight).toBe(0)
    expect(projection.totalCost).toBe(0)
  })
})

describe('plant production capacity', () => {
  it('calculates capacity percent from first plant vs second plant', () => {
    expect(capacityDeltaPct(19.84, 14.88)).toBeCloseTo(33.3333)
  })

  it('normalizes production by capacity', () => {
    expect(productionYieldKwhPerKwp(12_400, 19.84)).toBeCloseTo(625)
  })

  it('calculates capacity-adjusted production surplus', () => {
    expect(capacityAdjustedProductionSurplus(12_400, 9_000, 19.84, 14.88)).toBeCloseTo(400)
  })

  it('returns undefined for missing or zero capacity inputs', () => {
    expect(productionYieldKwhPerKwp(100, 0)).toBeUndefined()
    expect(capacityDeltaPct(10, 0)).toBeUndefined()
    expect(capacityAdjustedProductionSurplus(100, 80, 10, 0)).toBeUndefined()
  })
})

describe('capacity-aware production projection', () => {
  const projection: ProductionProjection = {
    monthlyKwh: Array.from({ length: 12 }, () => 3_200),
    dailyKwh: Array.from({ length: 12 }, () => 100),
    periods: [
      {
        effectiveDate: new Date('2025-06-28T00:00:00'),
        modules: 9,
        capacityKwp: 3.69,
        monthlyKwh: Array.from({ length: 12 }, () => 900),
        dailyKwh: Array.from({ length: 12 }, () => 30),
      },
      {
        effectiveDate: new Date('2025-08-11T00:00:00'),
        spendingId: 1,
        modules: 19,
        capacityKwp: 7.79,
        monthlyKwh: Array.from({ length: 12 }, () => 1_900),
        dailyKwh: Array.from({ length: 12 }, () => 60),
      },
      {
        effectiveDate: new Date('2026-02-15T00:00:00'),
        spendingId: 2,
        modules: 32,
        capacityKwp: 13.12,
        monthlyKwh: Array.from({ length: 12 }, () => 3_200),
        dailyKwh: Array.from({ length: 12 }, () => 100),
      },
    ],
  }

  it('activates a new stage on the exact commissioning date', () => {
    expect(productionProjectionPeriodAt(new Date('2025-08-10T00:00:00'), projection)?.modules).toBe(9)
    expect(productionProjectionPeriodAt(new Date('2025-08-11T00:00:00'), projection)?.modules).toBe(19)
    expect(expectedProductionForDay(new Date('2025-08-10T00:00:00'), projection)).toBe(30)
    expect(expectedProductionForDay(new Date('2025-08-11T00:00:00'), projection)).toBe(60)
  })

  it('clips launch month and prorates transition months by calendar day', () => {
    expect(expectedProductionForMonth(new Date('2025-06-01T00:00:00'), projection, new Date('2025-06-28T00:00:00')))
      .toBeCloseTo(900 * 3 / 30)
    expect(expectedProductionForMonth(new Date('2025-08-01T00:00:00'), projection))
      .toBeCloseTo((900 * 10 + 1_900 * 21) / 31)
    expect(expectedProductionForMonth(new Date('2026-02-01T00:00:00'), projection))
      .toBeCloseTo((1_900 * 14 + 3_200 * 14) / 28)
  })

  it('uses monthly and daily row granularity without changing legacy projections', () => {
    const monthlyRow = projectionMonth('2025-08-01', 0)
    const dailyRow = { ...monthlyRow, month: '2025-08-11', date: new Date('2025-08-11T00:00:00') }
    const legacy: ProductionProjection = {
      monthlyKwh: Array.from({ length: 12 }, () => 1_200),
      dailyKwh: Array.from({ length: 12 }, () => 40),
    }

    expect(expectedProductionForRow(monthlyRow, projection)).toBeCloseTo((900 * 10 + 1_900 * 21) / 31)
    expect(expectedProductionForRow(dailyRow, projection)).toBe(60)
    expect(expectedProductionForMonth(monthlyRow.date, legacy)).toBe(1_200)
    expect(expectedProductionForDay(dailyRow.date, legacy)).toBe(40)
  })

  it('calculates a weighted all-history performance factor from completed months', () => {
    const rows = [
      projectionMonth('2025-07-01', 450),
      projectionMonth('2025-08-01', ((900 * 10 + 1_900 * 21) / 31) * 0.5),
      projectionMonth('2026-02-01', 9_999),
    ]

    expect(normalizedProductionPerformance(rows, projection, new Date('2025-06-28T00:00:00'), new Date('2026-02-10T00:00:00')))
      .toBeCloseTo(0.5)
  })

  it('returns date-weighted capacity across an upgrade month', () => {
    expect(dateWeightedProjectionCapacity([projectionMonth('2025-08-01', 0)], projection))
      .toBeCloseTo((3.69 * 10 + 7.79 * 21) / 31)
  })

  it('uses zero expectation and selection-aware capacity across an outage', () => {
    const outageProjection: ProductionProjection = {
      monthlyKwh: Array.from({ length: 12 }, () => 3_200),
      dailyKwh: Array.from({ length: 12 }, () => 100),
      periods: [
        {
          effectiveDate: new Date('2025-06-28T00:00:00'),
          modules: 32,
          capacityKwp: 13.12,
          monthlyKwh: Array.from({ length: 12 }, () => 3_200),
          dailyKwh: Array.from({ length: 12 }, () => 100),
        },
        {
          effectiveDate: new Date('2026-10-10T00:00:00'),
          modules: 21,
          capacityKwp: 8.61,
          monthlyKwh: Array.from({ length: 12 }, () => 2_100),
          dailyKwh: Array.from({ length: 12 }, () => 70),
        },
        {
          effectiveDate: new Date('2026-11-01T00:00:00'),
          modules: 0,
          capacityKwp: 0,
          monthlyKwh: Array.from({ length: 12 }, () => 0),
          dailyKwh: Array.from({ length: 12 }, () => 0),
        },
      ],
    }

    expect(projectionCapacityRangeForRow(projectionMonth('2026-09-01', 0), outageProjection)).toEqual({
      startKwp: 13.12,
      endKwp: 13.12,
    })
    expect(projectionCapacityRangeForRow(projectionMonth('2026-10-01', 0), outageProjection)).toEqual({
      startKwp: 13.12,
      endKwp: 8.61,
    })
    expect(projectionCapacityRangeForRow({
      month: '2026-10-15',
      date: new Date('2026-10-15T00:00:00'),
    }, outageProjection)).toEqual({
      startKwp: 8.61,
      endKwp: 8.61,
    })
    expect(projectionCapacityRangeForRow(projectionMonth('2026-11-01', 0), outageProjection)).toEqual({
      startKwp: 0,
      endKwp: 0,
    })
    expect(expectedProductionForMonth(new Date('2026-11-01T00:00:00'), outageProjection)).toBe(0)
  })

  it('links every matching event to its spending', () => {
    const damageProjection: ProductionProjection = {
      ...projection,
      periods: [
        ...projection.periods!,
        {
          effectiveDate: new Date('2026-03-01T00:00:00'),
          spendingId: 7,
          modules: 21,
          capacityKwp: 8.61,
          monthlyKwh: Array.from({ length: 12 }, () => 2_100),
          dailyKwh: Array.from({ length: 12 }, () => 70),
        },
        {
          effectiveDate: new Date('2026-04-01T00:00:00'),
          spendingId: 7,
          modules: 33,
          capacityKwp: 13.53,
          monthlyKwh: Array.from({ length: 12 }, () => 3_300),
          dailyKwh: Array.from({ length: 12 }, () => 110),
        },
      ],
    }

    expect(productionProjectionTransitionsForSpending(projection, 1)).toEqual([{
      effectiveDate: new Date('2025-08-11T00:00:00'),
      fromModules: 9,
      toModules: 19,
      fromCapacityKwp: 3.69,
      toCapacityKwp: 7.79,
    }])
    expect(productionProjectionTransitionsForSpending(damageProjection, 7)).toEqual([
      {
        effectiveDate: new Date('2026-03-01T00:00:00'),
        fromModules: 32,
        toModules: 21,
        fromCapacityKwp: 13.12,
        toCapacityKwp: 8.61,
      },
      {
        effectiveDate: new Date('2026-04-01T00:00:00'),
        fromModules: 21,
        toModules: 33,
        fromCapacityKwp: 8.61,
        toCapacityKwp: 13.53,
      },
    ])
    expect(productionProjectionTransitionsForSpending(projection, 999)).toEqual([])
  })
})

function projectionMonth(date: string, production: number): MonthRow {
  const [year, month] = date.split('-')

  return {
    month: `${month}.${year}`,
    date: new Date(`${date}T00:00:00`),
    production,
    exportDay: 0,
    exportNight: 0,
    importDay: 0,
    importNight: 0,
    consumedDay: 0,
    consumedNight: 0,
    consumedTotal: 0,
    importTotal: 0,
    balance: 0,
    exportPrice: 0,
    exportPriceDay: 0,
    exportPriceNight: 0,
    exportPersonalIncomeTax: 0,
    exportMilitary: 0,
    importPriceDay: 0,
    importPriceNight: 0,
    consumedPayment: 0,
    electricityPayment: 0,
    electricitySavings: 0,
    usdRate: 1,
    roiUsd: 0,
    isCommercial: false,
  }
}

describe('prices and taxes', () => {
  it('calculates export taxes and net export price', () => {
    expect(exportTaxRate(tariff)).toBe(0.25)
    expect(netExportPrice(tariff)).toBe(4.5)
    expect(netExportNightPrice({ ...tariff, exportNight: 4 })).toBe(3)
  })

  it('calculates consumed and weighted import prices', () => {
    expect(consumedPrice(row, tariff)).toBe(388.8)
    expect(weightedImportPrice(row, tariff)).toBe(3.6)
    expect(weightedImportPrice({ ...row, importDay: 0, importNight: 0 }, tariff)).toBe(tariff.importDay)
    expect(weightedImportPrice({ ...row, importDay: 0, importNight: 0 }, { ...tariff, importDay: 0 })).toBe(tariff.importNight)
  })

  it('charges all net import at electric heating rates below threshold', () => {
    const breakdown = importCostBreakdown(1144.83, 847.17, electricHeatingTariff)

    expect(breakdown.discountedDay).toBeCloseTo(1144.83)
    expect(breakdown.discountedNight).toBeCloseTo(847.17)
    expect(breakdown.regularDay).toBe(0)
    expect(breakdown.regularNight).toBe(0)
    expect(breakdown.total).toBeCloseTo(1144.83 * 2.64 + 847.17 * 1.32)
  })

  it('splits electric heating excess proportionally by balanced day/night import', () => {
    const breakdown = importCostBreakdown(1164.35, 895.65, electricHeatingTariff)

    expect(breakdown.regularDay).toBeCloseTo(33.91, 1)
    expect(breakdown.regularNight).toBeCloseTo(26.09, 1)
    expect(breakdown.discountedDay).toBeCloseTo(1130.44, 1)
    expect(breakdown.discountedNight).toBeCloseTo(869.56, 1)
    expect(breakdown.total).toBeCloseTo(
      1130.44 * 2.64 +
      869.56 * 1.32 +
      33.91 * 4.32 +
      26.09 * 2.16,
      0,
    )
  })
})

describe('self consumption', () => {
  it('uses measured day/night self consumption when available', () => {
    expect(selfConsumed(row)).toBe(70)
    expect(selfConsumptionSavings(row, tariff)).toBeCloseTo(280.8)
  })

  it('falls back to production minus export at weighted import price', () => {
    const inferred: EnergySnapshot = {
      production: 50,
      exportDay: 15,
      exportNight: 0,
      importDay: 20,
      importNight: 10,
      consumedDay: 10,
      consumedNight: 5,
    }

    expect(selfConsumptionSavings(inferred, tariff)).toBe(126)
  })
})

describe('payment and savings', () => {
  it('charges remaining import after commercial export offset', () => {
    expect(payment(row, tariff, true)).toBeCloseTo(0)
    expect(payment({ ...row, exportDay: 15, exportNight: 0 }, tariff, true)).toBe(-54)
  })

  it('applies electric heating threshold after proportional export offset', () => {
    const nearThreshold: EnergySnapshot = {
      production: 0,
      exportDay: 9,
      exportNight: 0,
      importDay: 1150,
      importNight: 851,
      consumedDay: 1150,
      consumedNight: 851,
    }
    const aboveThreshold: EnergySnapshot = {
      production: 0,
      exportDay: 10,
      exportNight: 0,
      importDay: 1170,
      importNight: 900,
      consumedDay: 1170,
      consumedNight: 900,
    }

    expect(payment(nearThreshold, electricHeatingTariff, true)).toBeCloseTo(
      -(1144.83 * 2.64 + 847.17 * 1.32),
      0,
    )
    expect(payment(aboveThreshold, electricHeatingTariff, true)).toBeCloseTo(
      -(
        1130.44 * 2.64 +
        869.56 * 1.32 +
        33.91 * 4.32 +
        26.09 * 2.16
      ),
      0,
    )
  })

  it('falls back to regular import rates without electric heating eligibility', () => {
    expect(payment({ ...row, exportDay: 15, exportNight: 0 }, tariff, true)).toBe(-54)
  })

  it('pays export surplus after taxes in commercial periods', () => {
    expect(payment({ ...row, exportDay: 50, exportNight: 0 }, tariff, true)).toBe(90)
  })

  it('pays export surplus with day/night export prices by export split', () => {
    const splitTariff = { ...tariff, exportNight: 4 }
    const splitRow = { ...row, exportDay: 40, exportNight: 20, importDay: 10, importNight: 10 }

    expect(exportPayout(splitRow, splitTariff)).toBeCloseTo(160)
    expect(payment(splitRow, splitTariff, true)).toBeCloseTo(160)
  })

  it('ignores export offset before commercial date', () => {
    expect(payment(row, tariff, false)).toBe(-108)
    expect(savings(row, tariff, false)).toBeCloseTo(280.8)
  })

  it('calculates commercial savings as consumed price plus net payment', () => {
    expect(savings({ ...row, exportDay: 15, exportNight: 0 }, tariff, true)).toBe(334.8)
  })
})

describe('green tariff receipt reconciliation', () => {
  const receiptRow: MonthRow = {
    month: 'May 2026',
    date: new Date('2026-05-01T00:00:00'),
    production: 300,
    exportDay: 180,
    exportNight: 20,
    importDay: 40,
    importNight: 10,
    consumedDay: 100,
    consumedNight: 50,
    consumedTotal: 150,
    importTotal: 50,
    balance: -150,
    exportPrice: 6,
    exportPriceDay: 6,
    exportPriceNight: 4,
    exportPersonalIncomeTax: 18,
    exportMilitary: 5,
    importPriceDay: 4.32,
    importPriceNight: 2.16,
    consumedPayment: 0,
    electricityPayment: 669.9,
    electricitySavings: 0,
    usdRate: 40,
    roiUsd: 0,
    isCommercial: true,
  }
  const report: GreenTariffReport = {
    account: 'synthetic-account',
    eic: '00X0000000000000',
    actDate: '2026-05-31',
    energy: {
      grid: { importKwh: 50, exportKwh: 200 },
      payable: { consumerKwh: 0, supplierKwh: 150 },
    },
    purchase: {
      greenTariff: { kwh: 135, priceKopPerKwh: 600, amountUah: 810 },
      weightedPrice: { kwh: 15, priceKopPerKwh: 400, amountUah: 60 },
    },
    payment: {
      grossUah: 870,
      taxes: { personalIncomeUah: 156.6, militaryLevyUah: 43.5 },
      netUah: 669.9,
    },
  }

  it('reconciles matching grid, payable, split-price payout, and taxes', () => {
    const result = greenTariffReceiptReconciliation(receiptRow, report)

    expect(result.grid.importKwh.delta).toBe(0)
    expect(result.grid.exportKwh.delta).toBe(0)
    expect(result.payable.consumerKwh.delta).toBe(0)
    expect(result.payable.supplierKwh.delta).toBe(0)
    expect(result.settlement.grossUah.solaroid).toBeCloseTo(870)
    expect(result.settlement.netUah.solaroid).toBeCloseTo(669.9)
    expect(result.taxes.personalIncomeUah.solaroid).toBeCloseTo(156.6)
    expect(result.taxes.militaryLevyUah.solaroid).toBeCloseTo(43.5)
    expect(result.summary.withheldUah).toBeCloseTo(200.1)
    expect(result.summary.effectiveGrossUahPerKwh).toBeCloseTo(5.8)
    expect(result.summary.effectiveNetUahPerKwh).toBeCloseTo(4.466)
    expect(result.summary.withheldTaxPercent).toBeCloseTo(23)
    expect(result.energySource).toBe('home-assistant')
  })

  it('calculates receipt-minus-Solaroid deltas and unsigned percentages', () => {
    const result = greenTariffReceiptReconciliation(receiptRow, {
      ...report,
      energy: {
        grid: { importKwh: 51, exportKwh: 198 },
        payable: { consumerKwh: 2, supplierKwh: 155 },
      },
    })

    expect(result.grid.importKwh.delta).toBe(1)
    expect(result.grid.importKwh.deltaPercent).toBe(2)
    expect(result.grid.exportKwh.delta).toBe(-2)
    expect(result.grid.exportKwh.deltaPercent).toBe(1)
    expect(result.payable.supplierKwh.delta).toBe(5)
    expect(result.payable.supplierKwh.deltaPercent).toBeCloseTo(3.3333)
  })

  it('checks purchase rows, totals, and net arithmetic without tolerance states', () => {
    const result = greenTariffReceiptReconciliation(receiptRow, {
      ...report,
      purchase: {
        greenTariff: { kwh: 135, priceKopPerKwh: 600, amountUah: 811 },
        weightedPrice: { kwh: 15, priceKopPerKwh: 400, amountUah: 60 },
      },
      payment: {
        ...report.payment,
        grossUah: 872,
        netUah: 670,
      },
    })

    expect(result.arithmetic.supplierPayableKwh.delta).toBe(0)
    expect(result.arithmetic.greenTariffAmountUah.delta).toBe(1)
    expect(result.arithmetic.weightedPriceAmountUah.delta).toBe(0)
    expect(result.arithmetic.grossUah.delta).toBe(1)
    expect(result.arithmetic.netUah.delta).toBeCloseTo(-1.9)
  })

  it('preserves small purchase rounding differences', () => {
    const result = greenTariffReceiptReconciliation(receiptRow, {
      ...report,
      purchase: {
        ...report.purchase,
        weightedPrice: { kwh: 3, priceKopPerKwh: 333.33, amountUah: 10 },
      },
    })

    expect(result.arithmetic.weightedPriceAmountUah.solaroid).toBeCloseTo(9.9999)
    expect(result.arithmetic.weightedPriceAmountUah.delta).toBeCloseTo(0.0001)
  })

  it('handles zero comparison baselines', () => {
    expect(reconciliationValue(0, 0).deltaPercent).toBe(0)
    expect(reconciliationValue(5, 0).deltaPercent).toBeUndefined()
  })

  it('calculates gross split-price payout before taxes', () => {
    expect(grossExportPayout(receiptRow, {
      importDay: 4.32,
      importNight: 2.16,
      export: 6,
      exportNight: 4,
      exportTaxes: [],
    })).toBeCloseTo(870)
  })

  it('identifies utility-meter energy as the Solaroid source', () => {
    const result = greenTariffReceiptReconciliation({
      ...receiptRow,
      utilityMeter: {
        ha: { importDay: 39, importNight: 10, exportDay: 179, exportNight: 20 },
        utility: { importDay: 40, importNight: 10, exportDay: 180, exportNight: 20 },
      },
    }, report)

    expect(result.energySource).toBe('utility-meter')
  })
})

describe('monthly tariff what-if', () => {
  const baseRow: MonthRow = {
    month: 'May 2026',
    date: new Date('2026-05-01T00:00:00'),
    production: 300,
    exportDay: 180,
    exportNight: 20,
    importDay: 40,
    importNight: 10,
    consumedDay: 100,
    consumedNight: 50,
    consumedTotal: 150,
    importTotal: 50,
    balance: -150,
    exportPrice: 6,
    exportPriceDay: 6,
    exportPriceNight: 4,
    exportPersonalIncomeTax: 18,
    exportMilitary: 5,
    importPriceDay: 4.32,
    importPriceNight: 2.16,
    consumedPayment: 540,
    electricityPayment: 669.9,
    electricitySavings: 1_209.9,
    usdRate: 40,
    roiUsd: 30.2475,
    isCommercial: true,
  }
  const scenario: MonthTariffScenario = {
    netExportDayUahPerKwh: 9.24,
    importDayUahPerKwh: 8.64,
    importNightUahPerKwh: 4.32,
    usdRate: 40,
  }

  it('scales both gross export zones proportionally and recalculates commercial values', () => {
    const result = repriceMonthRow(baseRow, scenario)

    expect(result.exportPriceDay).toBeCloseTo(12)
    expect(result.exportPriceNight).toBeCloseTo(8)
    expect(result.importPriceDay).toBeCloseTo(8.64)
    expect(result.importPriceNight).toBeCloseTo(4.32)
    expect(result.consumedPayment).toBeCloseTo(1_080)
    expect(result.electricityPayment).toBeCloseTo(1_339.8)
    expect(result.electricitySavings).toBeCloseTo(2_419.8)
    expect(result.roiUsd).toBeCloseTo(60.495)
  })

  it('recalculates non-commercial import payment without paying export', () => {
    const result = repriceMonthRow({
      ...baseRow,
      exportDay: 30,
      exportNight: 0,
      importDay: 20,
      importNight: 10,
      balance: 0,
      isCommercial: false,
    }, scenario)

    expect(result.electricityPayment).toBeCloseTo(-216)
    expect(result.electricitySavings).toBeCloseTo(864)
  })

  it('preserves the electric-heating threshold calculation', () => {
    const heatingRow: MonthRow = {
      ...baseRow,
      production: 0,
      exportDay: 0,
      exportNight: 0,
      importDay: 1_164.35,
      importNight: 895.65,
      consumedDay: 1_164.35,
      consumedNight: 895.65,
      importTotal: 2_060,
      consumedTotal: 2_060,
      balance: 2_060,
      electricHeatingThresholdKwh: 2_000,
    }
    const result = repriceMonthRow(heatingRow, {
      ...scenario,
      importDayUahPerKwh: 2.64,
      importNightUahPerKwh: 1.32,
    })

    expect(result.electricityPayment).toBeCloseTo(-importCostBreakdown(1_164.35, 895.65, electricHeatingTariff).total)
  })

  it('aggregates repriced daily values for a commercial transition month', () => {
    const before = { ...baseRow, month: '2026-05-10', date: new Date('2026-05-10T00:00:00'), isCommercial: false }
    const after = { ...baseRow, month: '2026-05-20', date: new Date('2026-05-20T00:00:00'), isCommercial: true }
    const expectedBefore = repriceMonthRow(before, scenario)
    const expectedAfter = repriceMonthRow(after, scenario)
    const result = repriceMonthRow(baseRow, scenario, [before, after])

    expect(result.electricityPayment).toBeCloseTo(expectedBefore.electricityPayment + expectedAfter.electricityPayment)
    expect(result.electricitySavings).toBeCloseTo(expectedBefore.electricitySavings + expectedAfter.electricitySavings)
  })

  it('does not invent a proportional export price from a zero baseline', () => {
    const result = repriceMonthRow({ ...baseRow, exportPrice: 0, exportPriceDay: 0, exportPriceNight: 0 }, scenario)

    expect(result.exportPriceDay).toBe(0)
    expect(result.exportPriceNight).toBe(0)
  })

  it('changes USD ROI without changing canonical UAH financial values', () => {
    const result = repriceMonthRow(baseRow, {
      netExportDayUahPerKwh: 4.62,
      importDayUahPerKwh: 4.32,
      importNightUahPerKwh: 2.16,
      usdRate: 50,
    })

    expect(result.electricityPayment).toBeCloseTo(669.9)
    expect(result.electricitySavings).toBeCloseTo(1_209.9)
    expect(result.usdRate).toBe(50)
    expect(result.roiUsd).toBeCloseTo(24.198)
  })
})
