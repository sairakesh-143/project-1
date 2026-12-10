export type Risk = 'Critical' | 'High' | 'Watch' | 'Safe' | 'Unknown'

export type Batch = {
  id: string
  batchNumber: string
  quantity: number
  expiryDate: string
  expiryDays: number
  expired: boolean
  recalled: boolean
  compatible: boolean
  coldChain: boolean
}

export type Forecast = {
  available: number
  pending: number
  dailyConsumption: number | null
  daysRemaining: number | null
  stockoutDate: string | null
  risk: Risk
  reorderPoint: number | null
  suggestedOrder: number | null
  forecastMethod: string
}

export type StockItem = {
  id: string
  facilityId: string
  facility: string
  medicineId: string
  medicine: string
  category: string
  unit: string
  stock: number
  totalOnHand: number
  safetyStock: number
  committed: number
  pending: number
  dailyDemand: number | null
  leadTime: number
  batches: Batch[]
  forecast: Forecast
}

export type Facility = {
  id: string
  name: string
  type: string
  region: string
  coldChainStorage: boolean
}

export type Medicine = {
  id: string
  name: string
  category: string
  unit: string
  leadTime: number
  coldChain: boolean
}

export type Snapshot = {
  facilities: Facility[]
  medicines: Medicine[]
  inventory: StockItem[]
  history: { facilityId: string; medicineId: string; date: string; quantity: number }[]
  alerts: { id: string; type: string; severity: string; facility: string; medicine: string; message: string; createdAt: string }[]
  generatedAt: string
  dataLabel: string
  revision: number
}