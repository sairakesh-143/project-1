import type { Snapshot } from './types'
import { auth } from './firebase'

export async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers)
  const token = await auth?.currentUser?.getIdToken()
  if (token) headers.set('Authorization', `Bearer ${token}`)
  const response = await fetch(path, { ...init, headers })
  const payload = await response.json().catch(() => ({})) as { detail?: string }
  if (!response.ok) throw new Error(payload.detail || `Request failed (${response.status}).`)
  return payload as T
}

export function getSnapshot() {
  return apiRequest<Snapshot>('/api/snapshot')
}