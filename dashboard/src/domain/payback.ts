import { moneyFromUah, rowRoiMoney, sumRowsRoiMoney, type Currency } from './money'
import { avoidedImportCost, importCostBreakdown, importEnergyCost, normalizedProductionPerformance, projectedMonthTariff, projectSolarSelfConsumption, regularImportDayPrice, regularImportNightPrice, totalInvestmentMoney, totalInvestmentUsd } from './formulas'
import type { MonthRow, PlantSpending, ProductionProjection, Tariff } from './types'

export interface PaybackResult {
  readonly recovered: number
  readonly progress: number
  readonly dailyAverage: number
  readonly remaining: number
  readonly daysLeft: number | null
  readonly payoffDuration: { readonly months: number; readonly days: number } | null
  readonly investment: number
  readonly investmentUsd: number
}

export interface CommercialEndRecoveryResult {
  readonly recovered: number
  readonly progress: number
  readonly roiDate: Date | null
  readonly roiDuration: { readonly months: number; readonly days: number } | null
  readonly roiRemainingDuration: { readonly months: number; readonly days: number } | null
  readonly roiPhase: 'commercial' | 'post-commercial' | null
  readonly details: CommercialRecoveryDetails | null
}

export interface CommercialRecoveryDetails {
  readonly annualProduction: {
    readonly kwh: number
    readonly source: 'pvgis' | 'pvgis-adjusted' | 'all-time-data' | 'actual-fallback'
    readonly closedYearCount: number
  }
  readonly annualConsumption: {
    readonly source: 'all-time-data' | 'default-assumption'
    readonly dayKwh: number
    readonly nightKwh: number
    readonly totalKwh: number
    readonly dayValue: number
    readonly nightValue: number
    readonly totalValue: number
  }
  readonly annualSurplus: {
    readonly kwh: number
    readonly value: number
  }
  readonly commercialStartDate?: Date
  readonly commercialEndDate?: Date
  readonly selfConsumptionSource?: 'history' | 'upper-bound'
}

interface CommercialMonthOverride {
  readonly tariff: Tariff
  readonly usdRate: number
}

interface RecoveryMonthProjection {
  readonly rows: readonly MonthRow[]
  readonly launchDate: Date
  readonly commercialDate?: Date
  readonly commercialEndDate: Date
  readonly forecastEnd: Date
  readonly currency: Currency
  readonly annualProductionKwh: number
  readonly consumption: Pick<CommercialRecoveryDetails['annualConsumption'], 'dayKwh' | 'nightKwh' | 'totalKwh'>
  readonly tariffOverrides?: ReadonlyMap<string, CommercialMonthOverride>
  readonly heatingThreshold?: number
  readonly history: readonly MonthRow[]
  readonly projection?: ProductionProjection | null
}

export interface CurrentMonthRecoveryForecast {
  readonly date: Date
  readonly recovery: number
}

const DEFAULT_ANNUAL_SELF_CONSUMPTION_KWH = 17_000
const SELF_CONSUMPTION_DAY_SHARE = 2 / 3
const ROI_FORECAST_MAX_YEARS = 60

export function calculatePayback({
  rows,
  currency,
  launchDate,
  spendings,
  spendingUsdRate,
  today = new Date(),
}: {
  readonly rows: readonly MonthRow[]
  readonly currency: Currency
  readonly launchDate?: Date
  readonly spendings: readonly PlantSpending[]
  readonly spendingUsdRate: (spending: PlantSpending) => number
  readonly today?: Date
}): PaybackResult | null {
  const totalInvestment = totalInvestmentUsd(spendings)
  if (!totalInvestment) return null

  const investment = totalInvestmentMoney({
    spendings,
    currency,
    spendingUsdRate,
  })
  const recovered = sumRowsRoiMoney(rows, currency)
  const remaining = Math.max(0, investment - recovered)
  const progress = Math.min(100, Math.max(0, (recovered / investment) * 100))
  const startDate = launchDate ?? rows[0]?.date
  const elapsedDays = startDate ? Math.max(1, daysBetween(startDate, today) + 1) : 0
  const dailyAverage = elapsedDays ? recovered / elapsedDays : 0
  const daysLeft = remaining <= 0 ? 0 : dailyAverage > 0 ? Math.ceil(remaining / dailyAverage) : null
  const payoffDuration = daysLeft === null ? null : fullDurationBetween(today, addDays(today, daysLeft))

  return { recovered, progress, dailyAverage, remaining, daysLeft, payoffDuration, investment, investmentUsd: totalInvestment }
}

export function calculateCommercialEndRecovery({
  rows,
  payback,
  currency,
  commercialDate,
  launchDate,
  endDate,
  projection,
  tariffOverrides,
  tariffRows = rows,
  electricHeatingThresholdKwh,
  currentMonthForecast,
  today = new Date(),
}: {
  readonly rows: readonly MonthRow[]
  readonly payback: PaybackResult
  readonly currency: Currency
  readonly commercialDate?: Date
  readonly launchDate?: Date
  readonly endDate: Date
  readonly projection?: ProductionProjection | null
  readonly tariffOverrides?: ReadonlyMap<string, CommercialMonthOverride>
  readonly tariffRows?: readonly MonthRow[]
  readonly electricHeatingThresholdKwh?: number
  readonly currentMonthForecast?: CurrentMonthRecoveryForecast
  readonly today?: Date
}): CommercialEndRecoveryResult {
  if (!launchDate || (commercialDate && endDate <= launchDate)) {
    return progressResult(payback.recovered, payback.investment, null, launchDate ?? rows[0]?.date ?? new Date(), today, null)
  }

  return projectedRecovery({
    rows,
    launchDate,
    commercialDate: commercialDate ? monthStart(commercialDate) : undefined,
    commercialEndDate: endDate,
    investment: payback.investment,
    currency,
    projection,
    tariffOverrides,
    tariffRows,
    electricHeatingThresholdKwh,
    currentMonthForecast,
    today,
  })
}

function projectedRecovery({
  rows,
  launchDate,
  commercialDate,
  commercialEndDate,
  investment,
  currency,
  projection,
  tariffOverrides,
  tariffRows,
  electricHeatingThresholdKwh,
  currentMonthForecast,
  today,
}: {
  readonly rows: readonly MonthRow[]
  readonly launchDate: Date
  readonly commercialDate?: Date
  readonly commercialEndDate: Date
  readonly investment: number
  readonly currency: Currency
  readonly projection?: ProductionProjection | null
  readonly tariffOverrides?: ReadonlyMap<string, CommercialMonthOverride>
  readonly tariffRows: readonly MonthRow[]
  readonly electricHeatingThresholdKwh?: number
  readonly currentMonthForecast?: CurrentMonthRecoveryForecast
  readonly today: Date
}): CommercialEndRecoveryResult {
  const horizonStart = commercialDate ? commercialEndDate : maxDate(launchDate, today)
  const forecastEnd = addMonths(horizonStart, ROI_FORECAST_MAX_YEARS * 12)
  const currentMonth = monthStart(today)
  const activeCurrentMonthForecast = currentMonthForecast && monthKey(currentMonthForecast.date) === monthKey(currentMonth)
    ? currentMonthForecast
    : undefined
  const completedRows = rows.filter((row) => row.date < currentMonth)
  const productionBasis = annualProductionBasis(completedRows, launchDate, projection, today)
  const consumptionBasis = annualConsumptionBasis(completedRows, launchDate, today)
  const measuredHistory = completedRows.filter((row) => row.production > 0)
  const history = measuredHistory.length ? measuredHistory : rows.filter((row) => row.date <= today)
  const heatingThreshold = electricHeatingThresholdKwh ?? tariffRows.find((row) => row.electricHeatingThresholdKwh)?.electricHeatingThresholdKwh
  const details = commercialRecoveryDetails(tariffRows, productionBasis, consumptionBasis, commercialDate, commercialEndDate, currency, heatingThreshold, history)
  const rowsByMonth = new Map(rows.map((row) => [monthKey(row.date), row]))
  const monthProjection: RecoveryMonthProjection = {
    rows: tariffRows,
    launchDate,
    commercialDate,
    commercialEndDate,
    forecastEnd,
    currency,
    annualProductionKwh: productionBasis.kwh,
    consumption: consumptionBasis,
    tariffOverrides,
    heatingThreshold,
    history,
    projection,
  }
  let recovered = 0
  let recoveredAtCommercialEnd = 0
  let roiDate: Date | null = null

  for (const month of monthsBetween(launchDate, forecastEnd)) {
    const row = rowsByMonth.get(monthKey(month))
    const value = activeCurrentMonthForecast && monthKey(month) === monthKey(currentMonth)
      ? activeCurrentMonthForecast.recovery
      : month < currentMonth
        ? row ? rowRoiMoney(row, currency) : 0
        : projectedMonthRecovery(month, monthProjection)

    if (month < commercialEndDate) {
      recoveredAtCommercialEnd += value
    }

    if (!roiDate && recovered + value >= investment && value > 0) {
      const remaining = investment - recovered
      const monthStartDate = monthStart(month)
      const monthEndDate = addMonths(monthStartDate, 1)
      const days = daysBetween(monthStartDate, monthEndDate)
      roiDate = addDays(monthStartDate, Math.ceil(days * (remaining / value)))
    }

    recovered += value
  }

  return progressResult(commercialDate ? recoveredAtCommercialEnd : sumRowsRoiMoney(rows, currency), investment, roiDate, launchDate, today, details)
}

function projectedMonthRecovery(
  month: Date,
  {
    rows,
    launchDate,
    commercialDate,
    commercialEndDate,
    forecastEnd,
    currency,
    annualProductionKwh,
    consumption,
    tariffOverrides,
    heatingThreshold,
    history,
    projection,
  }: RecoveryMonthProjection,
) {
  const activeShare = monthOverlapShare(month, launchDate, forecastEnd)
  if (activeShare <= 0) return 0

  const commercialShare = commercialDate ? monthOverlapShare(month, commercialDate, commercialEndDate) : 0
  const row = tariffRowForMonth(rows, month, commercialShare > 0) ?? tariffRowForMonth(rows, month)
  if (!row) return 0

  const override = tariffOverrides?.get(monthKey(month))
  const tariff = override?.tariff ?? projectedMonthTariff(tariffFromRow(row), month, heatingThreshold)

  if (!commercialDate || month < commercialDate) {
    const pvgisAnnual = projection?.monthlyKwh.reduce((sum, value) => sum + value, 0) ?? 0
    const monthlyProduction = pvgisAnnual > 0 && projection
      ? projection.monthlyKwh[month.getMonth()] * annualProductionKwh / pvgisAnnual
      : annualProductionKwh / 12
    const consumedDay = consumption.dayKwh / 12 * activeShare
    const consumedNight = consumption.nightKwh / 12 * activeShare
    const solar = projectSolarSelfConsumption(monthlyProduction * activeShare, consumedDay, consumedNight, history)
    return moneyFromUah(avoidedImportCost(consumedDay, consumedNight, solar, tariff), currency, override?.usdRate ?? row.usdRate)
  }

  const selfConsumption = (consumption.totalKwh / 12) * activeShare
  const paidExport = annualPaidExport(annualProductionKwh, consumption.totalKwh) / 12 * commercialShare
  const selfConsumptionDay = selfConsumption * SELF_CONSUMPTION_DAY_SHARE
  const selfConsumptionNight = selfConsumption - selfConsumptionDay
  const recovery =
    paidExport * netExportPrice(tariff) +
    importEnergyCost(selfConsumptionDay, selfConsumptionNight, tariff)

  return moneyFromUah(recovery, currency, override?.usdRate ?? row.usdRate)
}

function annualPaidExport(annualProduction: number, annualSelfConsumption: number) {
  return Math.max(0, annualProduction - annualSelfConsumption)
}

function progressResult(
  recovered: number,
  investment: number,
  roiDate: Date | null,
  launchDate: Date,
  today: Date,
  details: CommercialRecoveryDetails | null,
): CommercialEndRecoveryResult {
  const clamped = Math.min(investment, Math.max(0, recovered))
  return {
    recovered: clamped,
    progress: investment ? Math.min(100, Math.max(0, (clamped / investment) * 100)) : 0,
    roiDate,
    roiDuration: roiDate ? fullDurationBetween(launchDate, roiDate) : null,
    roiRemainingDuration: roiDate ? fullDurationBetween(today, roiDate) : null,
    roiPhase: roiDate && details?.commercialStartDate && details.commercialEndDate && roiDate >= details.commercialStartDate
      ? roiDate < details.commercialEndDate ? 'commercial' : 'post-commercial'
      : null,
    details,
  }
}

function annualProductionBasis(
  rows: readonly MonthRow[],
  launchDate: Date,
  projection: ProductionProjection | null | undefined,
  today: Date,
): CommercialRecoveryDetails['annualProduction'] {
  const pvgisAnnual = projection?.monthlyKwh.reduce((sum, value) => sum + value, 0) ?? 0
  if (projection) {
    const factor = normalizedProductionPerformance(rows, projection, launchDate, today)
    return {
      kwh: pvgisAnnual * (factor ?? 1),
      source: factor !== undefined ? 'pvgis-adjusted' : 'pvgis',
      closedYearCount: 0,
    }
  }

  const allTimeProduction = annualizedAllTimeRows(rows, launchDate, today, (row) => row.production)
  if (allTimeProduction !== undefined) {
    return { kwh: allTimeProduction, source: 'all-time-data', closedYearCount: 0 }
  }

  return {
    kwh: rows.reduce((sum, row) => sum + row.production, 0),
    source: 'actual-fallback',
    closedYearCount: 0,
  }
}

function commercialRecoveryDetails(
  rows: readonly MonthRow[],
  production: CommercialRecoveryDetails['annualProduction'],
  consumptionBasis: Pick<CommercialRecoveryDetails['annualConsumption'], 'source' | 'dayKwh' | 'nightKwh' | 'totalKwh'>,
  commercialStartDate: Date | undefined,
  commercialEndDate: Date,
  currency: Currency,
  heatingThreshold: number | undefined,
  history: readonly MonthRow[],
): CommercialRecoveryDetails {
  const consumption = annualConsumptionValue(rows, consumptionBasis, currency, heatingThreshold)
  return {
    annualProduction: production,
    annualConsumption: consumption,
    annualSurplus: {
      kwh: annualPaidExport(production.kwh, consumption.totalKwh),
      value: annualSurplusValue(rows, production.kwh, consumption.totalKwh, currency),
    },
    ...(commercialStartDate ? { commercialStartDate, commercialEndDate } : {}),
    ...(!commercialStartDate ? { selfConsumptionSource: projectSolarSelfConsumption(production.kwh, consumption.dayKwh, consumption.nightKwh, history).source } : {}),
  }
}

function annualConsumptionBasis(
  rows: readonly MonthRow[],
  launchDate: Date,
  today: Date,
): Pick<CommercialRecoveryDetails['annualConsumption'], 'source' | 'dayKwh' | 'nightKwh' | 'totalKwh'> {
  const dayKwh = annualizedAllTimeRows(rows, launchDate, today, (row) => row.consumedDay)
  const nightKwh = annualizedAllTimeRows(rows, launchDate, today, (row) => row.consumedNight)
  if (dayKwh !== undefined && nightKwh !== undefined) {
    return { source: 'all-time-data', dayKwh, nightKwh, totalKwh: dayKwh + nightKwh }
  }

  return {
    source: 'default-assumption',
    dayKwh: DEFAULT_ANNUAL_SELF_CONSUMPTION_KWH * SELF_CONSUMPTION_DAY_SHARE,
    nightKwh: DEFAULT_ANNUAL_SELF_CONSUMPTION_KWH * (1 - SELF_CONSUMPTION_DAY_SHARE),
    totalKwh: DEFAULT_ANNUAL_SELF_CONSUMPTION_KWH,
  }
}

function annualConsumptionValue(
  rows: readonly MonthRow[],
  basis: Pick<CommercialRecoveryDetails['annualConsumption'], 'source' | 'dayKwh' | 'nightKwh' | 'totalKwh'>,
  currency: Currency,
  heatingThreshold?: number,
) {
  const monthlyDayKwh = basis.dayKwh / 12
  const monthlyNightKwh = basis.nightKwh / 12
  let dayValue = 0
  let nightValue = 0

  for (let monthIndex = 0; monthIndex < 12; monthIndex += 1) {
    const row = rows.at(-1)
    if (!row) continue

    const tariff = projectedMonthTariff(tariffFromRow(row), new Date(row.date.getFullYear(), monthIndex, 1), heatingThreshold)
    const breakdown = importCostBreakdown(monthlyDayKwh, monthlyNightKwh, tariff)
    const dayUah = breakdown.discountedDay * tariff.importDay + breakdown.regularDay * regularImportDayPrice(tariff)
    const nightUah = breakdown.discountedNight * tariff.importNight + breakdown.regularNight * regularImportNightPrice(tariff)
    dayValue += moneyFromUah(dayUah, currency, row.usdRate)
    nightValue += moneyFromUah(nightUah, currency, row.usdRate)
  }

  return {
    source: basis.source,
    dayKwh: basis.dayKwh,
    nightKwh: basis.nightKwh,
    totalKwh: basis.totalKwh,
    dayValue,
    nightValue,
    totalValue: dayValue + nightValue,
  }
}

function annualSurplusValue(rows: readonly MonthRow[], annualProduction: number, annualConsumption: number, currency: Currency) {
  const monthlySurplus = annualPaidExport(annualProduction, annualConsumption) / 12
  let value = 0

  for (let monthIndex = 0; monthIndex < 12; monthIndex += 1) {
    const row = tariffRowForMonthIndex(rows, monthIndex, true)
    if (!row) continue

    value += moneyFromUah(monthlySurplus * netExportPrice(tariffFromRow(row)), currency, row.usdRate)
  }

  return value
}

function monthsBetween(start: Date, end: Date) {
  const months: Date[] = []
  for (let cursor = monthStart(start); cursor < end; cursor = addMonths(cursor, 1)) {
    months.push(cursor)
  }
  return months
}

function monthStart(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1)
}

function monthKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

function netExportPrice(tariff: Tariff) {
  return tariff.export * (1 - tariff.exportTaxes.reduce((sum, [, value]) => sum + taxFraction(value), 0))
}

function tariffFromRow(row: MonthRow): Tariff {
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

function taxFraction(value: number) {
  return value > 1 ? value / 100 : value
}

function tariffRowForMonth(rows: readonly MonthRow[], month: Date, requirePaidExport = false) {
  const eligible = requirePaidExport ? rows.filter((row) => row.exportPriceDay > 0) : rows
  return [...eligible]
    .reverse()
    .find((row) => row.date <= month)
    ?? eligible.at(-1)
}

function tariffRowForMonthIndex(rows: readonly MonthRow[], monthIndex: number, requirePaidExport = false) {
  const eligible = requirePaidExport ? rows.filter((row) => row.exportPriceDay > 0) : rows
  return [...eligible]
    .reverse()
    .find((row) => row.date.getMonth() === monthIndex)
    ?? eligible.at(-1)
}

function annualizedAllTimeRows(
  rows: readonly MonthRow[],
  launchDate: Date,
  today: Date,
  value: (row: MonthRow) => number,
) {
  if (daysBetween(launchDate, today) < 365) return undefined

  const periodEnd = monthStart(today)
  const activeDays = daysBetween(launchDate, periodEnd)
  if (activeDays <= 0) return undefined

  const availableRows = rows.filter((row) => row.date >= monthStart(launchDate) && row.date < periodEnd)
  if (!availableRows.length) return undefined
  const total = availableRows.reduce((sum, row) => sum + value(row), 0)
  return (total / activeDays) * 365
}

function monthOverlapShare(month: Date, from: Date, to: Date) {
  const start = maxDate(monthStart(month), startOfDay(from))
  const end = minDate(addMonths(monthStart(month), 1), startOfDay(to))
  if (end <= start) return 0

  return daysBetween(start, end) / daysBetween(monthStart(month), addMonths(monthStart(month), 1))
}

function maxDate(first: Date, second: Date) {
  return first > second ? first : second
}

function minDate(first: Date, second: Date) {
  return first < second ? first : second
}

export function fullDurationBetween(start: Date, end: Date) {
  let months = (end.getFullYear() - start.getFullYear()) * 12 + end.getMonth() - start.getMonth()
  if (end.getDate() < start.getDate()) months -= 1
  months = Math.max(0, months)

  const monthAnchor = new Date(start)
  monthAnchor.setMonth(start.getMonth() + months)
  const millisecondsPerDay = 24 * 60 * 60 * 1000
  const days = Math.max(0, Math.floor((startOfDay(end).getTime() - startOfDay(monthAnchor).getTime()) / millisecondsPerDay))
  return { months, days }
}

export function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

export function daysBetween(start: Date, end: Date) {
  const millisecondsPerDay = 24 * 60 * 60 * 1000
  return Math.floor((startOfDay(end).getTime() - startOfDay(start).getTime()) / millisecondsPerDay)
}

export function addDays(date: Date, days: number) {
  const next = startOfDay(date)
  next.setDate(next.getDate() + days)
  return next
}

function addMonths(date: Date, months: number) {
  return new Date(date.getFullYear(), date.getMonth() + months, date.getDate())
}
