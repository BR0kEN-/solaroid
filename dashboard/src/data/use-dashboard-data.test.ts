import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { toLoadedPlant } from './supabase'
import { useDashboardData, type DashboardDataState } from './use-dashboard-data'
import { calculateCommercialEndRecovery, calculatePayback } from '../domain/payback'
import type { LoadedData } from '../domain/types'

function initialHookState(initialData?: LoadedData): DashboardDataState {
  let state: DashboardDataState | undefined
  function Probe() {
    state = useDashboardData(initialData)
    return null
  }
  renderToString(createElement(Probe))
  if (!state) throw new Error('Dashboard hook did not render')
  return state
}

function summerPlant(): LoadedData {
  return {
    ...toLoadedPlant({
      plant: { id: 'heating-fixture', launch_date: '2026-09-01', commercial_date: null, electric_heating_import_threshold_kwh: 2_000 },
      months: [{
        plant_id: 'heating-fixture', date: '2026-09-01', production: 100,
        consumption_day: 80, consumption_night: 20, import_day: 20, import_night: 10,
        export_day: 30, export_night: 0, uah_usd_rate: 50,
      }],
      days: [],
      tariffs: [{
        plant_id: 'heating-fixture', date: '2026-09-01', price_import_day: 4.32,
        price_import_night: 2.16, price_export_day: 0, price_export_night: 0, export_taxes: [],
      }],
      projection: { monthlyKwh: Array(12).fill(1_000), dailyKwh: Array(12).fill(100 / 3) },
    }),
    readablePlantIds: [],
    readablePlantScopes: {},
    spendings: [{ id: 1, date: new Date('2026-09-01T00:00:00'), type: 'initial', amountUsd: 1_000 }],
  }
}

describe('dashboard portal preload', () => {
  it('preserves all preloaded data in the real hook initializer', () => {
    const initialData = summerPlant()
    const state = initialHookState(initialData)
    expect(state).toMatchObject(initialData)
    expect(state.electricHeatingThresholdKwh).toBe(2_000)
    expect(state.rows[0].electricHeatingThresholdKwh).toBeUndefined()
    expect(state.isLoading).toBe(false)
    expect(state.isRefreshing).toBe(false)
  })

  it('uses winter discounts immediately with only summer telemetry, before refresh', () => {
    const state = initialHookState(summerPlant())
    const payback = calculatePayback({
      rows: state.rows, currency: 'UAH', launchDate: state.launchDate,
      spendings: state.spendings, spendingUsdRate: () => 50,
    })!
    const forecast = calculateCommercialEndRecovery({
      rows: state.rows, payback, currency: 'UAH', launchDate: state.launchDate,
      commercialDate: state.commercialDate, projection: state.projection,
      electricHeatingThresholdKwh: state.electricHeatingThresholdKwh,
      today: new Date('2026-09-01T00:00:00'), endDate: new Date('2030-01-01T00:00:00'),
    })
    const annualCost = (17_000 / 12) * (7 * 2.2 + 5 * 3.6)
    expect(forecast.details?.annualConsumption.totalValue).toBeCloseTo(annualCost)
  })

  it('retains the HA loading state without portal data', () => {
    const state = initialHookState()
    expect(state.isLoading).toBe(true)
    expect(state.rows).toEqual([])
    expect(state.electricHeatingThresholdKwh).toBeUndefined()
  })
})
