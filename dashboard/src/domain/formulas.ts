import type {
  EnergySnapshot,
  GreenTariffReconciliationValue,
  GreenTariffReport,
  GreenTariffReceiptReconciliation,
  MonthTariffScenario,
  MonthRow,
  PlantSpending,
  ProductionProjection,
  ProductionProjectionPeriod,
  Tariff,
} from './types'
import type { Currency } from './money'

export const PERCENT_DIVISOR = 100
export const ELECTRIC_HEATING_REGULAR_PRICE_MULTIPLIER = 4.32 / 2.64

export interface TotalInvestmentMoneyInput {
  readonly spendings: readonly PlantSpending[]
  readonly currency: Currency
  readonly spendingUsdRate: (spending: PlantSpending) => number
  readonly throughMonth?: Date
}

export interface MonthlyUsdRate {
  readonly date: Date
  readonly usdRate: number
}

function monthIndex(date: Date) {
  return date.getFullYear() * 12 + date.getMonth()
}

export function monthlyPaceEstimate(value: number, month: Date, asOf: Date) {
  if (
    !Number.isFinite(value)
    || month.getFullYear() !== asOf.getFullYear()
    || month.getMonth() !== asOf.getMonth()
  ) return undefined

  const monthDays = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
  const dayFraction = (
    asOf.getHours()
    + asOf.getMinutes() / 60
    + asOf.getSeconds() / 3_600
    + asOf.getMilliseconds() / 3_600_000
  ) / 24
  const elapsedDays = Math.min(monthDays, Math.max(1, asOf.getDate() - 1 + dayFraction))

  return (value / elapsedDays) * monthDays
}

function spendingApplies(spending: PlantSpending, throughMonth?: Date) {
  return !throughMonth || monthIndex(spending.date) <= monthIndex(throughMonth)
}

export function totalInvestmentUsd(
  spendings: readonly PlantSpending[],
  throughMonth?: Date,
) {
  return spendings.reduce(
    (sum, spending) => sum + (spendingApplies(spending, throughMonth) ? spending.amountUsd : 0),
    0,
  )
}

export function totalInvestmentMoney({
  spendings,
  currency,
  spendingUsdRate,
  throughMonth,
}: TotalInvestmentMoneyInput) {
  if (currency === 'USD') return totalInvestmentUsd(spendings, throughMonth)

  return spendings.reduce(
    (sum, spending) => sum + (
      spendingApplies(spending, throughMonth)
        ? spending.amountUsd * spendingUsdRate(spending)
        : 0
    ),
    0,
  )
}

export function investmentUsdRateForDate(
  date: Date,
  rows: readonly MonthlyUsdRate[],
  fallbackUsdRate = 1,
) {
  const matchingRate = rows.find((row) => monthIndex(row.date) === monthIndex(date))?.usdRate
  if (matchingRate && matchingRate > 0) return matchingRate

  let latestMonth = Number.NEGATIVE_INFINITY
  let latestRate: number | undefined
  rows.forEach((row) => {
    const rowMonth = monthIndex(row.date)
    if (row.usdRate > 0 && rowMonth >= latestMonth) {
      latestMonth = rowMonth
      latestRate = row.usdRate
    }
  })

  if (latestRate) return latestRate

  return fallbackUsdRate > 0 ? fallbackUsdRate : 1
}

export function spendingUsdInMonth(spendings: readonly PlantSpending[], month: Date) {
  return spendings.reduce(
    (sum, spending) => sum + (monthIndex(spending.date) === monthIndex(month) ? spending.amountUsd : 0),
    0,
  )
}

export function consumedTotal(row: EnergySnapshot) {
  return row.consumedDay + row.consumedNight
}

export function importTotal(row: EnergySnapshot) {
  return row.importDay + row.importNight
}

export function solarCoveragePercent(consumed: number, imported: number) {
  if (consumed <= 0) return 0
  return ((consumed - imported) / consumed) * PERCENT_DIVISOR
}

export function exportTotal(row: EnergySnapshot) {
  return row.exportDay + row.exportNight
}

export function productionProjectionPeriodAt(
  date: Date,
  projection?: ProductionProjection | null,
): ProductionProjectionPeriod | undefined {
  const periods = projection?.periods
  if (!periods?.length) return undefined

  let active: ProductionProjectionPeriod | undefined
  for (const period of periods) {
    if (startOfLocalDay(period.effectiveDate) > startOfLocalDay(date)) break
    active = period
  }

  return active
}

export function expectedProductionForDay(
  date: Date,
  projection?: ProductionProjection | null,
  launchDate?: Date,
) {
  if (!projection || (launchDate && startOfLocalDay(date) < startOfLocalDay(launchDate))) return undefined
  const period = productionProjectionPeriodAt(date, projection)
  const value = (period ?? projection).dailyKwh[date.getMonth()]
  return finiteProjectionValue(value)
}

export function expectedProductionForMonth(
  date: Date,
  projection?: ProductionProjection | null,
  launchDate?: Date,
) {
  if (!projection) return undefined
  const start = new Date(date.getFullYear(), date.getMonth(), 1)
  const end = new Date(date.getFullYear(), date.getMonth() + 1, 0)
  const activeStart = launchDate && startOfLocalDay(launchDate) > start
    ? startOfLocalDay(launchDate)
    : start
  if (activeStart > end) return undefined

  const periods = projection.periods
  const monthlyValue = finiteProjectionValue(projection.monthlyKwh[date.getMonth()])
  if (!periods?.length) {
    if (monthlyValue === undefined) return undefined
    return monthlyValue * (inclusiveDaysBetween(activeStart, end) / end.getDate())
  }

  let total = 0
  let hasValue = false
  for (let day = activeStart.getDate(); day <= end.getDate(); day += 1) {
    const current = new Date(date.getFullYear(), date.getMonth(), day)
    const period = productionProjectionPeriodAt(current, projection)
    const value = finiteProjectionValue(period?.monthlyKwh[date.getMonth()])
    if (value === undefined) continue
    total += value / end.getDate()
    hasValue = true
  }

  return hasValue ? total : undefined
}

export function expectedProductionForRow(
  row: Pick<MonthRow, 'date' | 'month'>,
  projection?: ProductionProjection | null,
  launchDate?: Date,
) {
  return /^\d{4}-\d{2}-\d{2}$/.test(row.month)
    ? expectedProductionForDay(row.date, projection, launchDate)
    : expectedProductionForMonth(row.date, projection, launchDate)
}

export function normalizedProductionPerformance(
  rows: readonly Pick<MonthRow, 'date' | 'month' | 'production'>[],
  projection?: ProductionProjection | null,
  launchDate?: Date,
  today = new Date(),
) {
  const currentMonth = new Date(today.getFullYear(), today.getMonth(), 1)
  let actual = 0
  let expected = 0

  for (const row of rows) {
    if (row.date >= currentMonth) continue
    const rowExpected = expectedProductionForMonth(row.date, projection, launchDate)
    if (rowExpected === undefined || rowExpected <= 0 || !Number.isFinite(row.production)) continue
    actual += row.production
    expected += rowExpected
  }

  if (expected <= 0) return undefined
  return actual / expected
}

export function projectionCapacityForDate(
  date: Date,
  projection?: ProductionProjection | null,
) {
  return productionProjectionPeriodAt(date, projection)?.capacityKwp
}

export function projectionModulesForDate(
  date: Date,
  projection?: ProductionProjection | null,
) {
  return productionProjectionPeriodAt(date, projection)?.modules
}

export interface ProjectionCapacityRange {
  readonly startKwp: number
  readonly endKwp: number
}

export function projectionCapacityRangeForRow(
  row: Pick<MonthRow, 'date' | 'month'>,
  projection?: ProductionProjection | null,
  launchDate?: Date,
  fallbackCapacityKwp?: number,
): ProjectionCapacityRange | undefined {
  const daily = /^\d{4}-\d{2}-\d{2}$/.test(row.month)
  const end = daily ? row.date : new Date(row.date.getFullYear(), row.date.getMonth() + 1, 0)
  const start = launchDate && launchDate > row.date && launchDate <= end ? launchDate : row.date
  const startKwp = projectionCapacityForDate(start, projection) ?? fallbackCapacityKwp
  const endKwp = projectionCapacityForDate(end, projection) ?? fallbackCapacityKwp
  if (startKwp === undefined || endKwp === undefined) return undefined

  return { startKwp, endKwp }
}

export interface ProductionProjectionTransition {
  readonly effectiveDate: Date
  readonly fromModules: number
  readonly toModules: number
  readonly fromCapacityKwp: number
  readonly toCapacityKwp: number
}

export function productionProjectionTransitionsForSpending(
  projection: ProductionProjection | null | undefined,
  spendingId: number,
): readonly ProductionProjectionTransition[] {
  const periods = projection?.periods ?? []

  return periods.flatMap((current, index) => {
    const previous = periods[index - 1]
    if (current.spendingId !== spendingId || !previous) return []

    return [{
      effectiveDate: current.effectiveDate,
      fromModules: previous.modules,
      toModules: current.modules,
      fromCapacityKwp: previous.capacityKwp,
      toCapacityKwp: current.capacityKwp,
    }]
  })
}

export function dateWeightedProjectionCapacity(
  rows: readonly Pick<MonthRow, 'date' | 'month'>[],
  projection?: ProductionProjection | null,
  launchDate?: Date,
) {
  let weightedCapacity = 0
  let activeDays = 0

  for (const row of rows) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(row.month)) {
      if (launchDate && startOfLocalDay(row.date) < startOfLocalDay(launchDate)) continue
      const capacity = projectionCapacityForDate(row.date, projection)
      if (capacity === undefined) continue
      weightedCapacity += capacity
      activeDays += 1
      continue
    }

    const end = new Date(row.date.getFullYear(), row.date.getMonth() + 1, 0)
    const start = launchDate && startOfLocalDay(launchDate) > row.date
      ? startOfLocalDay(launchDate)
      : new Date(row.date.getFullYear(), row.date.getMonth(), 1)
    if (start > end) continue
    for (let day = start.getDate(); day <= end.getDate(); day += 1) {
      const current = new Date(row.date.getFullYear(), row.date.getMonth(), day)
      const capacity = projectionCapacityForDate(current, projection)
      if (capacity === undefined) continue
      weightedCapacity += capacity
      activeDays += 1
    }
  }

  return activeDays ? weightedCapacity / activeDays : undefined
}

function finiteProjectionValue(value: number | undefined) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function startOfLocalDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function inclusiveDaysBetween(start: Date, end: Date) {
  return Math.round((startOfLocalDay(end).getTime() - startOfLocalDay(start).getTime()) / 86_400_000) + 1
}

export function productionYieldKwhPerKwp(production: number, capacityKwp?: number) {
  if (!capacityKwp || capacityKwp <= 0) return undefined
  return production / capacityKwp
}

export function capacityDeltaPct(firstCapacityKwp?: number, secondCapacityKwp?: number) {
  if (!firstCapacityKwp || !secondCapacityKwp || secondCapacityKwp <= 0) return undefined
  return ((firstCapacityKwp - secondCapacityKwp) / secondCapacityKwp) * 100
}

export function capacityAdjustedProductionSurplus(
  firstProduction: number,
  secondProduction: number,
  firstCapacityKwp?: number,
  secondCapacityKwp?: number,
) {
  if (!firstCapacityKwp || !secondCapacityKwp || secondCapacityKwp <= 0) return undefined

  const expectedFirstProduction = secondProduction * (firstCapacityKwp / secondCapacityKwp)
  return firstProduction - expectedFirstProduction
}

export function balance(row: EnergySnapshot) {
  return importTotal(row) - exportTotal(row)
}

export function commercialBalance(row: EnergySnapshot, isCommercial: boolean) {
  return importTotal(row) - (isCommercial ? exportTotal(row) : 0)
}

export function exportTaxRate(tariff: Tariff) {
  return tariff.exportTaxes.reduce((sum, [, value]) => sum + value / PERCENT_DIVISOR, 0)
}

export function netExportPrice(tariff: Tariff) {
  return tariff.export * (1 - exportTaxRate(tariff))
}

export function netExportNightPrice(tariff: Tariff) {
  return tariff.exportNight * (1 - exportTaxRate(tariff))
}

export function exportPayout(row: EnergySnapshot, tariff: Tariff) {
  const surplus = Math.max(0, -commercialBalance(row, true))
  const totalExport = exportTotal(row)
  if (surplus <= 0 || totalExport <= 0) return 0

  const paidDay = surplus * (row.exportDay / totalExport)
  const paidNight = surplus - paidDay
  return paidDay * netExportPrice(tariff) + paidNight * netExportNightPrice(tariff)
}

export function grossExportPayout(row: EnergySnapshot, tariff: Tariff) {
  const surplus = Math.max(0, -commercialBalance(row, true))
  const totalExport = exportTotal(row)
  if (surplus <= 0 || totalExport <= 0) return 0

  const paidDay = surplus * (row.exportDay / totalExport)
  const paidNight = surplus - paidDay
  return paidDay * tariff.export + paidNight * tariff.exportNight
}

export function reconciliationValue(receipt: number, solaroid: number): GreenTariffReconciliationValue {
  const delta = receipt - solaroid
  const deltaPercent = solaroid === 0
    ? delta === 0 ? 0 : undefined
    : Math.abs(delta / solaroid) * PERCENT_DIVISOR

  return { receipt, solaroid, delta, deltaPercent }
}

export function greenTariffReceiptReconciliation(
  row: MonthRow,
  report: GreenTariffReport,
): GreenTariffReceiptReconciliation {
  const tariff: Tariff = {
    importDay: row.importPriceDay,
    importNight: row.importPriceNight,
    electricHeatingThresholdKwh: row.electricHeatingThresholdKwh,
    export: row.exportPriceDay,
    exportNight: row.exportPriceNight,
    exportTaxes: [
      ['vat', row.exportPersonalIncomeTax],
      ['mil', row.exportMilitary],
    ],
  }
  const solaroidGrossUah = grossExportPayout(row, tariff)
  const personalIncomeRate = percentageRate(row.exportPersonalIncomeTax)
  const militaryLevyRate = percentageRate(row.exportMilitary)
  const solaroidPersonalIncomeUah = solaroidGrossUah * personalIncomeRate
  const solaroidMilitaryLevyUah = solaroidGrossUah * militaryLevyRate
  const solaroidNetUah = solaroidGrossUah - solaroidPersonalIncomeUah - solaroidMilitaryLevyUah
  const solaroidConsumerKwh = Math.max(row.balance, 0)
  const solaroidSupplierKwh = Math.max(-row.balance, 0)
  const purchaseKwh = report.purchase.greenTariff.kwh + report.purchase.weightedPrice.kwh
  const greenTariffCalculatedUah = purchaseAmount(report.purchase.greenTariff.kwh, report.purchase.greenTariff.priceKopPerKwh)
  const weightedPriceCalculatedUah = purchaseAmount(report.purchase.weightedPrice.kwh, report.purchase.weightedPrice.priceKopPerKwh)
  const purchaseAmountUah = report.purchase.greenTariff.amountUah + report.purchase.weightedPrice.amountUah
  const withheldUah = report.payment.taxes.personalIncomeUah + report.payment.taxes.militaryLevyUah
  const calculatedNetUah = report.payment.grossUah - withheldUah
  const supplierPayableKwh = report.energy.payable.supplierKwh

  return {
    summary: {
      netUah: report.payment.netUah,
      supplierPayableKwh,
      withheldUah,
      effectiveGrossUahPerKwh: ratio(report.payment.grossUah, supplierPayableKwh),
      effectiveNetUahPerKwh: ratio(report.payment.netUah, supplierPayableKwh),
      withheldTaxPercent: ratio(withheldUah * PERCENT_DIVISOR, report.payment.grossUah),
    },
    energySource: row.utilityMeter ? 'utility-meter' : 'home-assistant',
    grid: {
      importKwh: reconciliationValue(report.energy.grid.importKwh, row.importTotal),
      exportKwh: reconciliationValue(report.energy.grid.exportKwh, exportTotal(row)),
    },
    payable: {
      consumerKwh: reconciliationValue(report.energy.payable.consumerKwh, solaroidConsumerKwh),
      supplierKwh: reconciliationValue(supplierPayableKwh, solaroidSupplierKwh),
    },
    settlement: {
      grossUah: reconciliationValue(report.payment.grossUah, solaroidGrossUah),
      netUah: reconciliationValue(report.payment.netUah, solaroidNetUah),
    },
    taxes: {
      personalIncomeUah: reconciliationValue(report.payment.taxes.personalIncomeUah, solaroidPersonalIncomeUah),
      militaryLevyUah: reconciliationValue(report.payment.taxes.militaryLevyUah, solaroidMilitaryLevyUah),
    },
    arithmetic: {
      supplierPayableKwh: reconciliationValue(supplierPayableKwh, purchaseKwh),
      greenTariffAmountUah: reconciliationValue(report.purchase.greenTariff.amountUah, greenTariffCalculatedUah),
      weightedPriceAmountUah: reconciliationValue(report.purchase.weightedPrice.amountUah, weightedPriceCalculatedUah),
      grossUah: reconciliationValue(report.payment.grossUah, purchaseAmountUah),
      netUah: reconciliationValue(report.payment.netUah, calculatedNetUah),
    },
  }
}

function percentageRate(value: number) {
  return value > 1 ? value / PERCENT_DIVISOR : value
}

function purchaseAmount(kwh: number, priceKopPerKwh: number) {
  return kwh * priceKopPerKwh / PERCENT_DIVISOR
}

function ratio(value: number, base: number) {
  return base === 0 ? undefined : value / base
}

function hasElectricHeatingTier(tariff: Tariff) {
  return Boolean(
    tariff.electricHeatingThresholdKwh &&
    tariff.electricHeatingThresholdKwh > 0,
  )
}

export function electricHeatingSeasonThreshold(date: Date, threshold?: number) {
  if (!threshold || threshold <= 0) return undefined
  return date.getMonth() >= 9 || date.getMonth() <= 3 ? threshold : undefined
}

export function projectedMonthTariff(tariff: Tariff, date: Date, heatingThreshold?: number): Tariff {
  const electricHeatingThresholdKwh = electricHeatingSeasonThreshold(
    date,
    heatingThreshold ?? tariff.electricHeatingThresholdKwh,
  )
  const divisor = electricHeatingThresholdKwh ? ELECTRIC_HEATING_REGULAR_PRICE_MULTIPLIER : 1

  return {
    ...tariff,
    importDay: regularImportDayPrice(tariff) / divisor,
    importNight: regularImportNightPrice(tariff) / divisor,
    electricHeatingThresholdKwh,
  }
}

export function regularImportDayPrice(tariff: Tariff) {
  return hasElectricHeatingTier(tariff) ? tariff.importDay * ELECTRIC_HEATING_REGULAR_PRICE_MULTIPLIER : tariff.importDay
}

export function regularImportNightPrice(tariff: Tariff) {
  return hasElectricHeatingTier(tariff) ? tariff.importNight * ELECTRIC_HEATING_REGULAR_PRICE_MULTIPLIER : tariff.importNight
}

export interface ImportCostBreakdown {
  readonly discountedDay: number
  readonly discountedNight: number
  readonly regularDay: number
  readonly regularNight: number
  readonly discountedCost: number
  readonly regularCost: number
  readonly total: number
}

export function importCostBreakdown(importDay: number, importNight: number, tariff: Tariff): ImportCostBreakdown {
  const currentImportTotal = importDay + importNight
  if (currentImportTotal <= 0) {
    return {
      discountedDay: 0,
      discountedNight: 0,
      regularDay: 0,
      regularNight: 0,
      discountedCost: 0,
      regularCost: 0,
      total: 0,
    }
  }

  if (!hasElectricHeatingTier(tariff)) {
    const regularCost = importDay * tariff.importDay + importNight * tariff.importNight
    return {
      discountedDay: 0,
      discountedNight: 0,
      regularDay: importDay,
      regularNight: importNight,
      discountedCost: 0,
      regularCost,
      total: regularCost,
    }
  }

  const threshold = tariff.electricHeatingThresholdKwh ?? 0
  const regularTotal = Math.max(0, currentImportTotal - threshold)
  const dayShare = importDay / currentImportTotal
  const regularDay = regularTotal * dayShare
  const regularNight = regularTotal - regularDay
  const discountedDay = importDay - regularDay
  const discountedNight = importNight - regularNight
  const discountedCost =
    discountedDay * tariff.importDay +
    discountedNight * tariff.importNight
  const regularCost = regularDay * regularImportDayPrice(tariff) + regularNight * regularImportNightPrice(tariff)

  return {
    discountedDay,
    discountedNight,
    regularDay,
    regularNight,
    discountedCost,
    regularCost,
    total: discountedCost + regularCost,
  }
}

export function importEnergyCost(importDay: number, importNight: number, tariff: Tariff) {
  return importCostBreakdown(importDay, importNight, tariff).total
}

export interface ConsumptionWithoutPlantProjection {
  readonly consumedDay: number
  readonly consumedNight: number
  readonly consumedTotal: number
  readonly lossesDay: number
  readonly lossesNight: number
  readonly lossesTotal: number
  readonly projectedDay: number
  readonly projectedNight: number
  readonly projectedTotal: number
  readonly dayCost: number
  readonly nightCost: number
  readonly totalCost: number
}

export function projectConsumptionWithoutPlant(
  consumedDay: number,
  consumedNight: number,
  inverterLosses: number,
  tariff: Tariff,
): ConsumptionWithoutPlantProjection {
  const safeConsumedDay = Math.max(0, consumedDay)
  const safeConsumedNight = Math.max(0, consumedNight)
  const consumedTotal = safeConsumedDay + safeConsumedNight
  const lossesTotal = Math.min(Math.max(0, inverterLosses), consumedTotal)
  const dayShare = consumedTotal > 0 ? safeConsumedDay / consumedTotal : 0
  const lossesDay = lossesTotal * dayShare
  const lossesNight = lossesTotal - lossesDay
  const projectedDay = safeConsumedDay - lossesDay
  const projectedNight = safeConsumedNight - lossesNight
  const projectedTotal = projectedDay + projectedNight
  const cost = importCostBreakdown(projectedDay, projectedNight, tariff)
  const dayCost = cost.discountedDay * tariff.importDay + cost.regularDay * regularImportDayPrice(tariff)
  const nightCost = cost.discountedNight * tariff.importNight + cost.regularNight * regularImportNightPrice(tariff)

  return {
    consumedDay: safeConsumedDay,
    consumedNight: safeConsumedNight,
    consumedTotal,
    lossesDay,
    lossesNight,
    lossesTotal,
    projectedDay,
    projectedNight,
    projectedTotal,
    dayCost,
    nightCost,
    totalCost: dayCost + nightCost,
  }
}

export function consumedPrice(row: EnergySnapshot, tariff: Tariff) {
  return importEnergyCost(row.consumedDay, row.consumedNight, tariff)
}

export function weightedImportPrice(row: EnergySnapshot, tariff: Tariff) {
  const currentImportTotal = importTotal(row)
  if (currentImportTotal <= 0) return tariff.importDay || tariff.importNight

  return importEnergyCost(row.importDay, row.importNight, tariff) / currentImportTotal
}

export function selfConsumed(row: EnergySnapshot) {
  return Math.max(0, row.production - exportTotal(row))
}

export interface ProjectedSolarSelfConsumption {
  readonly dayKwh: number
  readonly nightKwh: number
  readonly totalKwh: number
  readonly source: 'history' | 'upper-bound'
}

export function projectSolarSelfConsumption(
  productionKwh: number,
  consumedDay: number,
  consumedNight: number,
  history: readonly EnergySnapshot[],
): ProjectedSolarSelfConsumption {
  let production = 0
  let solarDay = 0
  let solarNight = 0

  for (const row of history) {
    if (row.production <= 0) continue
    const day = Math.max(0, row.consumedDay - row.importDay)
    const night = Math.max(0, row.consumedNight - row.importNight)
    const measured = day + night
    const onsite = Math.min(row.production, selfConsumed(row), consumedTotal(row), measured)
    const scale = measured > 0 ? onsite / measured : 0
    production += row.production
    solarDay += day * scale
    solarNight += night * scale
  }

  const consumed = Math.max(0, consumedDay) + Math.max(0, consumedNight)
  const measured = solarDay + solarNight
  const share = production > 0 ? measured / production : 1
  const dayShare = measured > 0 ? solarDay / measured : consumed > 0 ? consumedDay / consumed : 0
  const available = Math.max(0, productionKwh) * share
  const dayKwh = Math.min(Math.max(0, consumedDay), available * dayShare)
  const nightKwh = Math.min(Math.max(0, consumedNight), available * (1 - dayShare))

  return { dayKwh, nightKwh, totalKwh: dayKwh + nightKwh, source: production > 0 ? 'history' : 'upper-bound' }
}

export function avoidedImportCost(
  consumedDay: number,
  consumedNight: number,
  solar: ProjectedSolarSelfConsumption,
  tariff: Tariff,
) {
  return importEnergyCost(consumedDay, consumedNight, tariff)
    - importEnergyCost(Math.max(0, consumedDay - solar.dayKwh), Math.max(0, consumedNight - solar.nightKwh), tariff)
}

export function selfConsumptionSavings(row: EnergySnapshot, tariff: Tariff) {
  const measuredSelfConsumedDay = Math.max(0, row.consumedDay - row.importDay)
  const measuredSelfConsumedNight = Math.max(0, row.consumedNight - row.importNight)

  if (measuredSelfConsumedDay > 0 || measuredSelfConsumedNight > 0) {
    return consumedPrice(row, tariff) - importEnergyCost(row.importDay, row.importNight, tariff)
  }

  return selfConsumed(row) * weightedImportPrice(row, tariff)
}

export function payment(row: EnergySnapshot, tariff: Tariff, isCommercial = true) {
  const currentBalance = commercialBalance(row, isCommercial)

  if (currentBalance < 0) {
    return exportPayout(row, tariff)
  }

  const currentImportTotal = importTotal(row)
  if (currentImportTotal <= 0) return 0

  const paidExport = isCommercial ? exportTotal(row) : 0
  const coveredImportDay = paidExport * (row.importDay / currentImportTotal)
  const coveredImportNight = paidExport * (row.importNight / currentImportTotal)
  const remainingImportDay = row.importDay - coveredImportDay
  const remainingImportNight = row.importNight - coveredImportNight

  return -(
    importEnergyCost(remainingImportDay, remainingImportNight, tariff)
  )
}

export function savings(row: EnergySnapshot, tariff: Tariff, isCommercial = true) {
  if (!isCommercial) return selfConsumptionSavings(row, tariff)

  return consumedPrice(row, tariff) + payment(row, tariff, isCommercial)
}

export function tariffFromMonthRow(row: MonthRow): Tariff {
  return {
    importDay: row.importPriceDay,
    importNight: row.importPriceNight,
    electricHeatingThresholdKwh: row.electricHeatingThresholdKwh,
    export: row.exportPriceDay,
    exportNight: row.exportPriceNight,
    exportTaxes: [
      ['vat', row.exportPersonalIncomeTax],
      ['mil', row.exportMilitary],
    ],
  }
}

export function repriceMonthRow(
  row: MonthRow,
  scenario: MonthTariffScenario,
  transitionDailyRows: readonly MonthRow[] = [],
): MonthRow {
  const baseTariff = tariffFromMonthRow(row)
  const baseNetExportDay = netExportPrice(baseTariff)
  const exportScale = baseNetExportDay > 0
    ? scenario.netExportDayUahPerKwh / baseNetExportDay
    : 1
  const tariff: Tariff = {
    ...baseTariff,
    importDay: scenario.importDayUahPerKwh,
    importNight: scenario.importNightUahPerKwh,
    export: baseTariff.export * exportScale,
    exportNight: baseTariff.exportNight * exportScale,
  }
  const repriced = repriceFinancials(row, tariff, scenario.usdRate)
  const hasCommercialTransition = transitionDailyRows.some((dailyRow) => dailyRow.isCommercial)
    && transitionDailyRows.some((dailyRow) => !dailyRow.isCommercial)

  if (!hasCommercialTransition) return repriced

  const transitionFinancials = transitionDailyRows.reduce(
    (totals, dailyRow) => {
      const dailyTariff = tariffFromMonthRow(dailyRow)
      const adjustedDailyTariff: Tariff = {
        ...dailyTariff,
        importDay: scenario.importDayUahPerKwh,
        importNight: scenario.importNightUahPerKwh,
        export: dailyTariff.export * exportScale,
        exportNight: dailyTariff.exportNight * exportScale,
      }
      const adjustedDailyRow = repriceFinancials(dailyRow, adjustedDailyTariff)
      return {
        electricityPayment: totals.electricityPayment + adjustedDailyRow.electricityPayment,
        electricitySavings: totals.electricitySavings + adjustedDailyRow.electricitySavings,
      }
    },
    { electricityPayment: 0, electricitySavings: 0 },
  )

  return {
    ...repriced,
    electricityPayment: transitionFinancials.electricityPayment,
    electricitySavings: transitionFinancials.electricitySavings,
    roiUsd: scenario.usdRate ? transitionFinancials.electricitySavings / scenario.usdRate : 0,
  }
}

function repriceFinancials(row: MonthRow, tariff: Tariff, usdRate = row.usdRate): MonthRow {
  const consumedPayment = consumedPrice(row, tariff)
  const electricityPayment = payment(row, tariff, row.isCommercial)
  const electricitySavings = savings(row, tariff, row.isCommercial)

  return {
    ...row,
    exportPrice: tariff.export,
    exportPriceDay: tariff.export,
    exportPriceNight: tariff.exportNight,
    importPriceDay: tariff.importDay,
    importPriceNight: tariff.importNight,
    consumedPayment,
    electricityPayment,
    electricitySavings,
    usdRate,
    roiUsd: usdRate ? electricitySavings / usdRate : 0,
  }
}
