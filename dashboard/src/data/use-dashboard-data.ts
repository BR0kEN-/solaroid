import { useEffect, useState } from 'react'
import { loadDashboardData } from './supabase'
import type { DataState, LoadedData } from '../domain/types'

export interface DashboardDataState extends DataState {
  readonly isRefreshing: boolean
  readonly refresh: () => Promise<LoadedData | undefined>
}

type DashboardDataHookState = Omit<DashboardDataState, 'refresh'>

export function useDashboardData(initialData?: LoadedData): DashboardDataState {
  const [state, setState] = useState<DashboardDataHookState>(() => ({
    rows: [],
    dailyRows: [],
    readablePlantIds: [],
    readablePlantScopes: {},
    scopes: [],
    plantId: '',
    pvs: [],
    spendings: [],
    ...initialData,
    isLoading: !initialData,
    isRefreshing: false,
    updatedAt: new Date(),
  }))

  const refresh = async () => {
    setState((current) => ({ ...current, isRefreshing: true }))
    try {
      const data = await loadDashboardData()
      setState({ ...data, isLoading: false, isRefreshing: false, updatedAt: new Date() })
      return data
    } catch (error) {
      setState((current) => ({
        ...current,
        isLoading: false,
        isRefreshing: false,
        updatedAt: new Date(),
        error: error instanceof Error ? error.message : 'Could not load Supabase data',
      }))
      return undefined
    }
  }

  useEffect(() => {
    if (initialData) return
    void refresh()
  }, [initialData])

  return { ...state, refresh }
}
