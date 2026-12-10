import { useDeferredValue, useEffect, useState, type FormEvent, type ChangeEvent } from 'react'
import { getIdTokenResult, onAuthStateChanged, signOut, type User } from 'firebase/auth'
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore'
import {
  Activity, AlertTriangle, ArrowLeftRight, ArrowUpRight, Bell, Boxes,
  Building2, CalendarClock, Check, ChevronDown, Download, LogOut, Pencil, UserRound,
  FileText, HeartPulse, LayoutDashboard, Menu, PackageCheck, Plus, Search,
  ShieldCheck, ShoppingCart, Upload, X,
} from 'lucide-react'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { apiRequest, getSnapshot } from './api'
import AuthScreen, { type UserProfile } from './AuthScreen'
import ProfileDialog from './ProfileDialog'
import { auth, firebaseConfigured, firestore } from './firebase'
import type { Risk, Snapshot, StockItem, Batch, Facility, Medicine } from './types'
import './App.css'

type PageId = 'overview' | 'inventory' | 'predictions' | 'expiry' | 'redistribution' | 'procurement' | 'reports' | 'administration'
type Dialog = 'batch' | 'consumption' | null
type TransferResult = { safe: boolean; safeQuantity: number; reasons: string[]; donor: string; recipient: string; approvalRequired: boolean }
const NAV: { id: PageId; label: string; icon: typeof LayoutDashboard; group: string }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, group: 'Workspace' },
  { id: 'inventory', label: 'Medicine inventory', icon: Boxes, group: 'Workspace' },
  { id: 'predictions', label: 'Prediction center', icon: Activity, group: 'Intelligence' },
  { id: 'expiry', label: 'Expiry management', icon: CalendarClock, group: 'Intelligence' },
  { id: 'redistribution', label: 'Redistribution', icon: ArrowLeftRight, group: 'Intelligence' },
  { id: 'procurement', label: 'Procurement', icon: ShoppingCart, group: 'Operations' },
  { id: 'reports', label: 'Reports', icon: FileText, group: 'Manage' },
  { id: 'administration', label: 'Administration', icon: Building2, group: 'Manage' },
]
const riskOrder: Record<Risk, number> = { Critical: 0, High: 1, Watch: 2, Safe: 3, Unknown: 4 }
const numberFormat = new Intl.NumberFormat('en-US')
const dateInput = () => new Date().toISOString().slice(0, 10)
const shortDate = (value: string) => new Date(`${value}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

function App() {
  const [data, setData] = useState<Snapshot | null>(null)
  const [loadError, setLoadError] = useState('')
  const [page, setCurrentPage] = useState<PageId>(() => window.location.pathname === '/admin' ? 'administration' : 'overview')
  const [user, setUser] = useState<User | null>(null)
  const [profile, setProfile] = useState<UserProfile | null>(null)
  const [isAdmin, setIsAdmin] = useState(false)
  const [authReady, setAuthReady] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [profileError, setProfileError] = useState('')
  const [editingFacility, setEditingFacility] = useState<Facility | null>(null)
  const [editingMedicine, setEditingMedicine] = useState<Medicine | null>(null)
  const [facilityFilter, setFacilityFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [menuOpen, setMenuOpen] = useState(false)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [editing, setEditing] = useState<{ item: StockItem; batch: Batch } | null>(null)
  const [toast, setToast] = useState('')
  const [busy, setBusy] = useState(false)
  const [transferBusy, setTransferBusy] = useState(false)
  const [transferResult, setTransferResult] = useState<TransferResult | null>(null)
  const [medicineForTransfer, setMedicineForTransfer] = useState('')
  const [donorId, setDonorId] = useState('')
  const [recipientId, setRecipientId] = useState('')
  const [donorBatchId, setDonorBatchId] = useState('')
  const deferredSearch = useDeferredValue(search)

  function setPage(nextPage: PageId) {
    if (nextPage === 'administration' && !isAdmin) return
    const nextPath = nextPage === 'administration' ? '/admin' : '/'
    if (window.location.pathname !== nextPath) window.history.pushState({}, '', nextPath)
    setCurrentPage(nextPage)
  }

  useEffect(() => {
    if (!firebaseConfigured || !auth || !firestore) return
    const database = firestore
    return onAuthStateChanged(auth, async (currentUser) => {
      setAuthReady(false)
      setUser(currentUser)
      if (!currentUser) {
        setProfile(null)
        setIsAdmin(false)
        setData(null)
        setAuthReady(true)
        return
      }
      try {
        const token = await getIdTokenResult(currentUser)
        const admin = token.claims.admin === true
        setIsAdmin(admin)
        const profileRef = doc(database, 'users', currentUser.uid)
        const storedProfile = await getDoc(profileRef)
        const values = storedProfile.exists() ? storedProfile.data() : null
        const nextProfile: UserProfile = {
          uid: currentUser.uid,
          email: currentUser.email ?? '',
          displayName: String(values?.displayName || currentUser.displayName || ''),
          organization: String(values?.organization || ''),
          jobTitle: String(values?.jobTitle || ''),
          role: admin ? 'admin' : 'user',
        }
        if (!storedProfile.exists()) {
          await setDoc(profileRef, { ...nextProfile, role: 'user', createdAt: serverTimestamp(), updatedAt: serverTimestamp() })
        }
        setProfile(nextProfile)
        setProfileError('')
      } catch {
        setProfile({ uid: currentUser.uid, email: currentUser.email ?? '', displayName: currentUser.displayName ?? '', organization: '', jobTitle: '', role: 'user' })
        setIsAdmin(false)
        setProfileError('Could not load the Firestore profile. Check Firestore setup and security rules.')
      } finally {
        setAuthReady(true)
      }
    })
  }, [])

  useEffect(() => {
    function syncAdminRoute() {
      if (!authReady) return
      if (window.location.pathname === '/admin' && !isAdmin) {
        window.history.replaceState({}, '', '/')
        setCurrentPage('overview')
      } else {
        setCurrentPage(window.location.pathname === '/admin' ? 'administration' : 'overview')
      }
    }
    window.addEventListener('popstate', syncAdminRoute)
    syncAdminRoute()
    return () => window.removeEventListener('popstate', syncAdminRoute)
  }, [authReady, isAdmin])

  async function refresh() {
    try {
      setData(await getSnapshot())
      setLoadError('')
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not load the database.')
    }
  }

  useEffect(() => {
    if (!user) return
    let active = true
    async function loadSnapshot() {
      try {
        const snapshot = await getSnapshot()
        if (active) {
          setData(snapshot)
          setLoadError('')
        }
      } catch (error) {
        if (active) setLoadError(error instanceof Error ? error.message : 'Could not load the database.')
      }
    }
    void loadSnapshot()
    const interval = window.setInterval(() => { void loadSnapshot() }, 5000)
    return () => {
      active = false
      window.clearInterval(interval)
    }
  }, [user])

  if (!firebaseConfigured) return <AuthScreen />
  if (!authReady) return <main className="loading-screen"><div className="brand-mark"><HeartPulse size={22} /></div><p>Checking your Firebase session…</p></main>
  if (!user) return <AuthScreen />
  if (!profile) return <main className="loading-screen"><p>{profileError || 'Loading your profile…'}</p><button className="button secondary" onClick={() => void signOut(auth!)}>Sign out</button></main>

  const visibleNav = NAV.filter((item) => item.id !== 'administration' || isAdmin)

  if (!data) return <main className="loading-screen"><div className="brand-mark"><HeartPulse size={22} /></div><p>{loadError || 'Connecting to the live database…'}</p>{loadError && <button className="button primary" onClick={() => void refresh()}>Retry connection</button>}</main>

  const scoped = facilityFilter === 'all' ? data.inventory : data.inventory.filter((item) => item.facilityId === facilityFilter)
  const filtered = scoped.filter((item) => {
    const term = deferredSearch.trim().toLowerCase()
    const matchesText = !term || [item.facility, item.medicine, item.category, ...item.batches.map((batch) => batch.batchNumber)].some((value) => value.toLowerCase().includes(term))
    const matchesStatus = statusFilter === 'all' || (statusFilter === 'risk' ? ['Critical', 'High', 'Watch'].includes(item.forecast.risk) : statusFilter === 'expiry' ? item.batches.some((batch) => batch.expiryDays <= 30) : item.forecast.risk === statusFilter)
    return matchesText && matchesStatus
  })
  const risks = scoped.filter((item) => ['Critical', 'High', 'Watch'].includes(item.forecast.risk)).sort((a, b) => riskOrder[a.forecast.risk] - riskOrder[b.forecast.risk] || (a.forecast.daysRemaining ?? Infinity) - (b.forecast.daysRemaining ?? Infinity))
  const procurementItems = scoped.filter((item) => item.forecast.suggestedOrder !== null && item.forecast.suggestedOrder > 0).sort((a, b) => (b.forecast.suggestedOrder ?? 0) - (a.forecast.suggestedOrder ?? 0))
  const expiring = scoped.flatMap((item) => item.batches.map((batch) => ({ item, batch }))).filter(({ batch }) => batch.expiryDays <= 30).sort((a, b) => a.batch.expiryDate.localeCompare(b.batch.expiryDate))
  const expiredCount = scoped.flatMap((item) => item.batches).filter((batch) => batch.expired || batch.recalled).length
  const unitsTracked = scoped.reduce((total, item) => total + item.stock, 0)
  const pageTitle = NAV.find((item) => item.id === page)?.label ?? 'Overview'
  const trend = Object.values(data.history.reduce<Record<string, { date: string; issues: number }>>((result, point) => {
    if (facilityFilter !== 'all' && point.facilityId !== facilityFilter) return result
    result[point.date] ??= { date: point.date.slice(5), issues: 0 }
    result[point.date].issues += point.quantity
    return result
  }, {})).slice(-30)
  const facilityRisks = data.facilities.map((site) => ({ name: site.name, risks: data.inventory.filter((item) => item.facilityId === site.id && ['Critical', 'High'].includes(item.forecast.risk)).length }))

  function notify(message: string) {
    setToast(message)
    window.setTimeout(() => setToast(''), 3500)
  }

  async function submitJson(path: string, method: string, value: unknown) {
    setBusy(true)
    try {
      await apiRequest(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) })
      await refresh()
      notify('Saved to the live database.')
      return true
    } catch (error) {
      notify(error instanceof Error ? error.message : 'The change could not be saved.')
      return false
    } finally { setBusy(false) }
  }

  async function saveFacility(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    const saved = await submitJson('/api/facilities', 'POST', { name: values.get('name'), type: values.get('type'), region: values.get('region'), coldChainStorage: values.get('coldChainStorage') === 'on' })
    if (saved) form.reset()
  }

  async function saveMedicine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    const saved = await submitJson('/api/medicines', 'POST', { name: values.get('name'), category: values.get('category'), unit: values.get('unit'), leadTime: Number(values.get('leadTime')), coldChain: values.get('coldChain') === 'on' })
    if (saved) form.reset()
  }

  async function updateFacilityRecord(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editingFacility) return
    const values = new FormData(event.currentTarget)
    const saved = await submitJson(`/api/facilities/${editingFacility.id}`, 'PATCH', { name: values.get('name'), type: values.get('type'), region: values.get('region'), coldChainStorage: values.get('coldChainStorage') === 'on' })
    if (saved) setEditingFacility(null)
  }

  async function updateMedicineRecord(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editingMedicine) return
    const values = new FormData(event.currentTarget)
    const saved = await submitJson(`/api/medicines/${editingMedicine.id}`, 'PATCH', { name: values.get('name'), category: values.get('category'), unit: values.get('unit'), leadTime: Number(values.get('leadTime')), coldChain: values.get('coldChain') === 'on' })
    if (saved) setEditingMedicine(null)
  }

  async function logout() {
    if (auth) await signOut(auth)
    window.history.replaceState({}, '', '/')
    setCurrentPage('overview')
  }

  async function saveBatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const body = editing ? { quantity: Number(values.get('quantity')), expiryDate: values.get('expiryDate') } : {
      facilityId: values.get('facilityId'), medicineId: values.get('medicineId'), batchNumber: values.get('batchNumber'),
      quantity: Number(values.get('quantity')), expiryDate: values.get('expiryDate'), safetyStock: Number(values.get('safetyStock')),
      committed: Number(values.get('committed')), pending: Number(values.get('pending')),
    }
    const saved = await submitJson(editing ? `/api/batches/${editing.batch.id}` : '/api/inventory', editing ? 'PATCH' : 'POST', body)
    if (saved) { setDialog(null); setEditing(null) }
  }

  async function saveConsumption(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const saved = await submitJson('/api/consumption', 'POST', { facilityId: values.get('facilityId'), medicineId: values.get('medicineId'), consumedOn: values.get('consumedOn'), quantity: Number(values.get('quantity')) })
    if (saved) setDialog(null)
  }

  async function importCsv(event: ChangeEvent<HTMLInputElement>, kind: 'inventory' | 'consumption') {
    const file = event.target.files?.[0]
    if (!file) return
    setBusy(true)
    try {
      const result = await apiRequest<{ importedRows: number }>(`/api/import/${kind}`, { method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: await file.text() })
      await refresh()
      notify(`${result.importedRows} ${kind} rows imported.`)
    } catch (error) { notify(error instanceof Error ? error.message : 'CSV import failed.') }
    finally { setBusy(false); event.target.value = '' }
  }

  async function assessTransfer() {
    if (!donor || !recipient || !selectedDonorBatch) return
    const transferQuantity = Number(document.querySelector<HTMLInputElement>('#transfer-quantity')?.value ?? 0)
    const transitHours = Number(document.querySelector<HTMLInputElement>('#transit-hours')?.value ?? 0)
    const coldChainTransport = document.querySelector<HTMLInputElement>('#cold-chain-transport')?.checked ?? false
    setTransferBusy(true)
    setTransferResult(null)
    try {
      const result = await apiRequest<TransferResult>('/api/redistribution/assess', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ donorInventoryId: donor.id, recipientInventoryId: recipient.id, donorBatchId: selectedDonorBatch.id, quantity: transferQuantity, transitHours, coldChainTransport }) })
      setTransferResult(result)
    } catch (error) {
      setTransferResult({ safe: false, safeQuantity: 0, reasons: [error instanceof Error ? error.message : 'Assessment failed.'], donor: donor.facility, recipient: recipient.facility, approvalRequired: true })
    } finally { setTransferBusy(false) }
  }

  function exportCsv() {
    const rows = [['Facility', 'Medicine', 'Batch', 'Available', 'Unit', 'Daily demand', 'Days remaining', 'Risk', 'Expiry date', 'Suggested order']]
    filtered.forEach((item) => item.batches.forEach((batch) => rows.push([item.facility, item.medicine, batch.batchNumber, String(batch.quantity), item.unit, String(item.dailyDemand ?? ''), String(item.forecast.daysRemaining ?? ''), item.forecast.risk, batch.expiryDate, String(item.forecast.suggestedOrder ?? '')])))
    const csv = rows.map((row) => row.map((field) => `"${field.replaceAll('"', '""')}"`).join(',')).join('\n')
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
    link.download = 'medistock-inventory.csv'
    link.click()
    URL.revokeObjectURL(link.href)
  }

  function downloadTemplate(kind: 'inventory' | 'consumption') {
    const headers = kind === 'inventory'
      ? 'facility_name,facility_type,region,medicine_name,category,unit,lead_time_days,batch_number,quantity,expiry_date,safety_stock,committed,pending,cold_chain,recalled,cold_chain_storage'
      : 'facility_name,medicine_name,consumed_on,quantity'
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([`${headers}\n`], { type: 'text/csv' }))
    link.download = `medistock-${kind}-template.csv`
    link.click()
    URL.revokeObjectURL(link.href)
  }

  const pageDescriptions: Record<PageId, string> = {
    overview: 'Live inventory and consumption signals from your configured facilities.',
    inventory: 'Add batches, record usage, import source data, and maintain stock records.',
    predictions: 'Rule-based forecasts calculated only when sufficient consumption history exists.',
    expiry: 'Review recorded batches by expiry date using FEFO ordering.',
    redistribution: 'Assess a proposed movement using current stock, demand, batch, and facility data.',
    procurement: 'Calculate advisory replenishment quantities from actual records.',
    reports: 'Export the current database view as CSV.',
    administration: 'Configure the facilities and medicine catalog used by inventory records.',
  }

  const medicineChoices = [...new Map(data.inventory.map((item) => [item.medicineId, { id: item.medicineId, name: item.medicine }])).values()]
  const selectedMedicineId = medicineForTransfer || medicineChoices[0]?.id || ''
  const donors = data.inventory.filter((item) => item.medicineId === selectedMedicineId && item.batches.some((batch) => !batch.expired && !batch.recalled && batch.quantity > 0))
  const recipients = data.inventory.filter((item) => item.medicineId === selectedMedicineId && item.id !== donorId)
  const donor = donors.find((item) => item.id === donorId) ?? donors[0]
  const recipient = recipients.find((item) => item.id === recipientId) ?? recipients.find((item) => item.facilityId !== donor?.facilityId)
  const selectedDonorBatch = donor?.batches.find((batch) => batch.id === donorBatchId) ?? donor?.batches.find((batch) => !batch.expired && !batch.recalled && batch.quantity > 0)
  return <div className="app-shell">
    <aside className={`sidebar ${menuOpen ? 'sidebar-open' : ''}`}>
      <div className="brand"><div className="brand-mark"><HeartPulse size={21} strokeWidth={2.5} /></div><div><strong>MediStock</strong><span>SUPPLY INTELLIGENCE</span></div><button className="icon-button sidebar-close" aria-label="Close navigation" onClick={() => setMenuOpen(false)}><X size={18} /></button></div>
      <div className="network-status"><i /> SQLite · live <span>{data.facilities.length} facilities</span></div>
      <nav aria-label="Main navigation">{['Workspace', 'Intelligence', 'Operations', 'Manage'].map((group) => <div className="nav-group" key={group}><div className="nav-caption">{group}</div>{visibleNav.filter((item) => item.group === group).map(({ id, label, icon: Icon }) => <button key={id} className={`nav-item ${page === id ? 'nav-active' : ''}`} aria-current={page === id ? 'page' : undefined} onClick={() => { setPage(id); setMenuOpen(false) }}><Icon size={17} /><span>{label}</span>{id === 'predictions' && risks.length > 0 && <b>{risks.length}</b>}</button>)}</div>)}</nav>
      <div className="sidebar-bottom"><div className="prototype-note"><ShieldCheck size={16} /><span>Decision support only<br /><b>Human review required</b></span></div></div>
    </aside>

    <main className="main-shell"><header className="topbar"><div className="topbar-left"><button className="icon-button mobile-menu" aria-label="Open navigation" onClick={() => setMenuOpen(true)}><Menu size={20} /></button><div className="breadcrumb"><span>Network</span><i>/</i><strong>{pageTitle}</strong></div></div><div className="topbar-actions"><label className="facility-select"><Building2 size={15} /><select aria-label="Filter by facility" value={facilityFilter} onChange={(event) => setFacilityFilter(event.target.value)}><option value="all">All facilities</option>{data.facilities.map((site) => <option value={site.id} key={site.id}>{site.name}</option>)}</select><ChevronDown size={13} /></label><button className="icon-button notification" aria-label={`${data.alerts.length} live alerts`} onClick={() => setPage('predictions')}><Bell size={18} />{data.alerts.length > 0 && <i />}</button><button className="profile-menu" onClick={() => setProfileOpen(true)}><span className="avatar">{profile.displayName.slice(0, 2).toUpperCase() || <UserRound size={15} />}</span><span>{profile.displayName || profile.email}</span><ChevronDown size={13} /></button><button className="icon-button" aria-label="Sign out" title="Sign out" onClick={() => void logout()}><LogOut size={17} /></button></div></header>

    <div className="page-content"><div className="page-heading"><div><div className="eyebrow">{data.dataLabel} <span>·</span> {new Date(data.generatedAt).toLocaleTimeString()}</div><h1>{page === 'overview' ? 'Supply network overview' : pageTitle}</h1><p>{pageDescriptions[page]}</p></div><div className="heading-actions">{page === 'reports' && <button className="button primary" onClick={exportCsv}><Download size={15} /> Export CSV</button>}</div></div>

    {page === 'overview' && <>
      <section className="metric-grid"><Metric icon={Building2} label="Facilities" value={String(data.facilities.length)} detail="Configured locations" tone="blue" /><Metric icon={PackageCheck} label="Medicines" value={String(data.medicines.length)} detail="Catalog entries" tone="teal" /><Metric icon={Boxes} label="Usable units" value={numberFormat.format(unitsTracked)} detail="Excludes expired and recalled stock" tone="orange" /><Metric icon={AlertTriangle} label="High / critical risk" value={String(risks.filter((item) => ['Critical', 'High'].includes(item.forecast.risk)).length)} detail="Based on recorded consumption" tone="red" /></section>
      <section className="overview-grid"><div className="panel chart-panel"><div className="panel-heading"><div><h2>Recorded consumption</h2><p>Daily issues · latest 30 dates</p></div><span className="legend"><i /> Imported / recorded</span></div>{trend.length ? <div className="chart"><ResponsiveContainer width="100%" height="100%"><AreaChart data={trend} margin={{ top: 8, right: 12, bottom: 0, left: -18 }}><defs><linearGradient id="fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#168779" stopOpacity={0.19} /><stop offset="96%" stopColor="#168779" stopOpacity={0.01} /></linearGradient></defs><CartesianGrid vertical={false} stroke="#e9eeeb" strokeDasharray="3 4" /><XAxis dataKey="date" tickLine={false} axisLine={false} tick={{ fill: '#88928d', fontSize: 10 }} interval="preserveStartEnd" /><YAxis tickLine={false} axisLine={false} tick={{ fill: '#88928d', fontSize: 10 }} /><Tooltip /><Area type="monotone" dataKey="issues" name="Units issued" stroke="#16867b" strokeWidth={2.3} fill="url(#fill)" /></AreaChart></ResponsiveContainer></div> : <EmptyState title="No consumption history yet" detail="Record usage or import dated consumption CSV rows to build a live trend." action={() => setPage('inventory')} actionLabel="Open inventory" />}<div className="chart-foot"><span>Source: database consumption records</span><span>Forecasts require 7 daily records</span></div></div><div className="panel facility-panel"><div className="panel-heading"><div><h2>Risk by facility</h2><p>High and critical items</p></div><button className="text-button" onClick={() => setPage('predictions')}>View signals <ArrowUpRight size={13} /></button></div>{facilityRisks.length ? <div className="facility-chart"><ResponsiveContainer width="100%" height="100%"><BarChart data={facilityRisks} layout="vertical" margin={{ top: 3, right: 15, bottom: 0, left: 0 }}><CartesianGrid horizontal={false} stroke="#edf0ee" /><XAxis type="number" hide /><YAxis type="category" dataKey="name" width={120} tickLine={false} axisLine={false} tick={{ fill: '#63706a', fontSize: 10 }} /><Tooltip /><Bar dataKey="risks" name="At-risk items" radius={[0, 4, 4, 0]} barSize={13}>{facilityRisks.map((site) => <Cell key={site.name} fill={site.risks >= 4 ? '#db7655' : site.risks >= 2 ? '#e6ab45' : '#1e9184'} />)}</Bar></BarChart></ResponsiveContainer></div> : <EmptyState title="No facilities configured" detail="Add locations or import your first inventory file." action={() => setPage('administration')} actionLabel="Configure network" />}<div className="facility-legend"><span><i className="safe-dot" /> Low</span><span><i className="warn-dot" /> Elevated</span><span><i className="risk-dot" /> High</span></div></div></section>
      <section className="lower-grid"><div className="panel table-panel"><div className="panel-heading"><div><h2>Priority stockout signals</h2><p>Only forecasts with sufficient recorded history</p></div><button className="text-button" onClick={() => setPage('predictions')}>View center <ArrowUpRight size={13} /></button></div><StockTable items={risks.slice(0, 6)} compact /></div><aside className="panel alerts-panel"><div className="panel-heading"><div><h2>Needs attention</h2><p>Derived from database batches and forecasts</p></div><span className="alert-count">{data.alerts.length}</span></div>{data.alerts.length ? <div className="alert-list">{data.alerts.slice(0, 5).map((alert) => <div className="alert-row" key={alert.id}><span className={`alert-icon ${alert.severity.toLowerCase()}`}><AlertTriangle size={14} /></span><div><strong>{alert.medicine}</strong><span>{alert.facility} · {alert.message}</span></div><time>{alert.createdAt}</time></div>)}</div> : <EmptyState title="No current alerts" detail="Alerts appear when entered batch dates or consumption indicate a risk." />}<button className="text-button" onClick={() => setPage('expiry')}>Review expiry records <ArrowUpRight size={13} /></button></aside></section>
    </>}

    {page === 'inventory' && <section className="panel full-panel"><div className="toolbar"><label className="search-box"><Search size={15} /><input placeholder="Search medicine, batch or facility" value={search} onChange={(event) => setSearch(event.target.value)} /></label><select className="filter" aria-label="Filter status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="all">All records</option><option value="risk">Known risk</option><option value="Critical">Critical</option><option value="High">High</option><option value="Watch">Watch</option><option value="expiry">Expiring within 30 days</option></select><span className="result-count">{filtered.reduce((count, item) => count + item.batches.length, 0)} batches</span></div><div className="inventory-actions"><button className="button primary" disabled={!data.facilities.length || !data.medicines.length} onClick={() => { setEditing(null); setDialog('batch') }}><Plus size={15} /> Add batch</button><button className="button secondary" disabled={!data.inventory.length} onClick={() => setDialog('consumption')}><Activity size={15} /> Record consumption</button><label className={`button secondary ${busy ? 'disabled' : ''}`}><Upload size={15} /> Import inventory CSV<input aria-label="Import inventory CSV" type="file" accept=".csv,text/csv" disabled={busy} onChange={(event) => void importCsv(event, 'inventory')} /></label><label className={`button secondary ${busy ? 'disabled' : ''}`}><Upload size={15} /> Import usage CSV<input aria-label="Import consumption CSV" type="file" accept=".csv,text/csv" disabled={busy} onChange={(event) => void importCsv(event, 'consumption')} /></label><button className="text-button" onClick={() => downloadTemplate('inventory')}>Stock template</button><button className="text-button" onClick={() => downloadTemplate('consumption')}>Usage template</button></div>{!data.facilities.length || !data.medicines.length ? <EmptyState title="Set up your real catalog first" detail="There are no seeded records. Add a facility and medicine in Administration, or import a CSV with your actual source data." action={() => setPage('administration')} actionLabel="Open administration" /> : <BatchTable items={filtered} onEdit={(item, batch) => { setEditing({ item, batch }); setDialog('batch') }} />}</section>}

    {page === 'predictions' && <section className="page-grid"><div className="panel full-panel"><div className="panel-heading"><div><h2>Shortage outlook</h2><p>Observed 7-day consumption average compared with supplier lead time</p></div><span className="chip">Rule-based · no trained ML</span></div>{risks.length ? <StockTable items={risks} /> : <EmptyState title="No forecastable shortage signals" detail={data.inventory.length ? 'No item currently has a known high or critical risk. Unknown means fewer than 7 daily records, not a safe forecast.' : 'Add stock and dated usage records to calculate forecasts.'} action={() => setPage('inventory')} actionLabel="Open inventory" />}</div><div className="explain-strip"><CircleInfo /><div><strong>Forecast assumptions</strong><p>Days remaining = usable stock ÷ mean of the last 7 daily consumption records. Risk compares adjusted cover with supplier lead time. No demand history is fabricated; records with insufficient history are marked Unknown.</p></div></div></section>}

    {page === 'expiry' && <section className="panel full-panel"><div className="panel-heading"><div><h2>Batch expiry queue</h2><p>FEFO review · closest recorded expiry first</p></div><span className="chip"><PackageCheck size={13} /> {expiredCount} expired or recalled</span></div>{expiring.length ? <><div className="expiry-summary"><div><strong>{expiring.filter(({ batch }) => batch.expiryDays <= 7 && !batch.expired).length}</strong><span>Within 7 days</span></div><div><strong>{expiring.filter(({ batch }) => batch.expiryDays <= 15 && !batch.expired).length}</strong><span>Within 15 days</span></div><div><strong>{expiring.filter(({ batch }) => batch.expiryDays <= 30 && !batch.expired).length}</strong><span>Within 30 days</span></div><div><strong>{expiredCount}</strong><span>Expired / recalled batches</span></div></div><ExpiryTable rows={expiring} onEdit={(item, batch) => { setEditing({ item, batch }); setDialog('batch') }} /></> : <EmptyState title="No expiry records to review" detail="Batch expiry alerts will appear here after inventory is entered or imported." action={() => setPage('inventory')} actionLabel="Add inventory" />}</section>}

    {page === 'redistribution' && <section className="redistribution-layout"><div className="panel transfer-panel"><div className="panel-heading"><div><h2>Assess a facility transfer</h2><p>Uses current inventory and observed demand only</p></div><span className="chip warm"><ArrowLeftRight size={13} /> Advisory</span></div>{medicineChoices.length < 1 ? <EmptyState title="No transferable stock data" detail="Add batches and at least 7 daily consumption records for the recipient before assessing a transfer." action={() => setPage('inventory')} actionLabel="Open inventory" /> : <><label className="field">Medicine<select value={selectedMedicineId} onChange={(event) => { setMedicineForTransfer(event.target.value); setDonorId(''); setRecipientId(''); setTransferResult(null) }}>{medicineChoices.map((medicine) => <option key={medicine.id} value={medicine.id}>{medicine.name}</option>)}</select></label><div className="transfer-form-grid"><label className="field">Potential donor<select value={donor?.id ?? ''} onChange={(event) => { setDonorId(event.target.value); setDonorBatchId(''); setTransferResult(null) }}>{donors.map((item) => <option key={item.id} value={item.id}>{item.facility} · {item.stock} {item.unit}</option>)}</select></label><label className="field">Recipient<select value={recipient?.id ?? ''} onChange={(event) => { setRecipientId(event.target.value); setTransferResult(null) }}>{recipients.map((item) => <option key={item.id} value={item.id}>{item.facility} · {item.stock} on hand</option>)}</select></label></div>{donor && recipient && selectedDonorBatch ? <><div className="transfer-route"><div className="route-node"><span className="route-icon donor"><Building2 size={18} /></span><div><small>Donor stock</small><strong>{donor.facility}</strong><span>{donor.stock} usable {donor.unit}</span></div></div><div className="route-line"><span>Potential movement</span></div><div className="route-node"><span className="route-icon recipient"><Building2 size={18} /></span><div><small>Recipient cover</small><strong>{recipient.facility}</strong><span>{recipient.dailyDemand === null ? 'Insufficient history' : `${recipient.forecast.daysRemaining ?? '—'} days of cover`}</span></div></div></div><label className="field">Donor batch<select value={selectedDonorBatch.id} onChange={(event) => { setDonorBatchId(event.target.value); setTransferResult(null) }}>{donor.batches.filter((batch) => !batch.expired && !batch.recalled && batch.quantity > 0).map((batch) => <option key={batch.id} value={batch.id}>{batch.batchNumber} · {batch.quantity} units · expires {shortDate(batch.expiryDate)}</option>)}</select></label><div className="transfer-form-grid"><label className="field">Quantity<input id="transfer-quantity" type="number" min="1" max={Math.min(selectedDonorBatch.quantity, donor.stock)} defaultValue={Math.min(selectedDonorBatch.quantity, donor.stock)} /></label><label className="field">Transit time (hours)<input id="transit-hours" type="number" min="0" max="240" defaultValue="0" /></label></div>{(donor.batches.find((batch) => batch.id === selectedDonorBatch.id)?.coldChain) && <label className="toggle"><input id="cold-chain-transport" type="checkbox" /> Verified cold-chain transport available</label>}<div className="safety-checks"><div><ShieldCheck size={14} /> Donor safety and commitments reserved</div><div><CalendarClock size={14} /> Batch expiry checked against transit time</div><div><Check size={14} /> Medicine compatibility checked</div><div><AlertTriangle size={14} /> Approval required; assessment does not execute transfer</div></div><button className="button primary" disabled={transferBusy || !donors.length || !recipients.length} onClick={() => void assessTransfer()}><ArrowLeftRight size={15} />{transferBusy ? 'Assessing…' : 'Run safety assessment'}</button>{transferResult && <div className={`assessment ${transferResult.safe ? 'assessment-safe' : 'assessment-blocked'}`}><strong>{transferResult.safe ? 'Assessment passed' : 'Transfer blocked'}</strong><p>{transferResult.safe ? `${transferResult.safeQuantity} units are within recipient demand and donor safety limits. Authorised approval is still required.` : transferResult.reasons.join(' ')}</p></div>}</> : <EmptyState title="No compatible donor and recipient pair" detail="A donor needs usable batch stock; a recipient needs 7 days of consumption history. Select another medicine or add the missing records." action={() => setPage('inventory')} actionLabel="Manage inventory" />}</>}</div><aside className="panel transfer-notes"><h2>Safety conditions</h2><Note n="01" title="Protect donor stock">The safe ceiling subtracts safety stock and committed quantity, then caps the amount at recipient need through lead time.</Note><Note n="02" title="Check the selected batch">Expired, recalled, incompatible, undersized, or short-shelf-life batches are blocked.</Note><Note n="03" title="Confirm cold chain">Cold-chain stock requires confirmed transport and receiving-facility storage.</Note><div className="advisory-box"><ShieldCheck size={16} /> Assessment only. Movement requires an authorised human decision.</div></aside></section>}

    {page === 'procurement' && <section className="panel full-panel"><div className="panel-heading"><div><h2>Replenishment recommendations</h2><p>Lead-time demand + 14 days + safety stock − usable stock − pending orders</p></div><span className="chip">Advisory only</span></div>{procurementItems.length ? <StockTable items={procurementItems} procurement /> : <EmptyState title="No purchase quantities available" detail="Forecasts need at least 7 daily consumption records. Enter or import usage history; no purchase need is guessed." action={() => setPage('inventory')} actionLabel="Record or import data" />}</section>}

    {page === 'reports' && <section className="reports-grid"><div className="panel full-panel"><div className="panel-heading"><div><h2>Live inventory report</h2><p>Exports current database records, not demo data.</p></div><button className="button primary" onClick={exportCsv}><Download size={15} /> Download CSV</button></div><StockTable items={filtered.slice(0, 12)} /></div><div className="report-disclaimer"><FileText size={16} /> Use CSV templates in Medicine inventory to load actual facility and dated consumption records.</div></section>}

    {page === 'administration' && <section className="panel full-panel admin-edit-panel"><div className="panel-heading"><div><h2>Edit configured records</h2><p>Admin-only changes are written to SQLite and audited.</p></div><Pencil size={17} className="teal" /></div><div className="admin-edit-grid"><label className="field">Facility<select aria-label="Facility to edit" value={editingFacility?.id ?? ''} onChange={(event) => setEditingFacility(data.facilities.find((site) => site.id === event.target.value) ?? null)}><option value="">Select a facility</option>{data.facilities.map((site) => <option value={site.id} key={site.id}>{site.name}</option>)}</select></label><label className="field">Medicine<select aria-label="Medicine to edit" value={editingMedicine?.id ?? ''} onChange={(event) => setEditingMedicine(data.medicines.find((medicine) => medicine.id === event.target.value) ?? null)}><option value="">Select a medicine</option>{data.medicines.map((medicine) => <option value={medicine.id} key={medicine.id}>{medicine.name}</option>)}</select></label></div><div className="admin-edit-grid">{editingFacility && <form key={editingFacility.id} className="data-form" onSubmit={(event) => void updateFacilityRecord(event)}><label className="field">Name<input name="name" defaultValue={editingFacility.name} required /></label><label className="field">Type<input name="type" defaultValue={editingFacility.type} required /></label><label className="field">Region<input name="region" defaultValue={editingFacility.region} /></label><label className="toggle"><input name="coldChainStorage" type="checkbox" defaultChecked={editingFacility.coldChainStorage} /> Verified cold-chain storage</label><div className="dialog-actions"><button className="button secondary" type="button" onClick={() => setEditingFacility(null)}>Cancel</button><button className="button primary" disabled={busy}><Pencil size={14} /> Save facility</button></div></form>}{editingMedicine && <form key={editingMedicine.id} className="data-form" onSubmit={(event) => void updateMedicineRecord(event)}><label className="field">Name<input name="name" defaultValue={editingMedicine.name} required /></label><label className="field">Category<input name="category" defaultValue={editingMedicine.category} /></label><label className="field">Unit<input name="unit" defaultValue={editingMedicine.unit} required /></label><label className="field">Lead time (days)<input name="leadTime" type="number" min="0" max="365" defaultValue={editingMedicine.leadTime} required /></label><label className="toggle"><input name="coldChain" type="checkbox" defaultChecked={editingMedicine.coldChain} /> Cold-chain required</label><div className="dialog-actions"><button className="button secondary" type="button" onClick={() => setEditingMedicine(null)}>Cancel</button><button className="button primary" disabled={busy}><Pencil size={14} /> Save medicine</button></div></form>}</div></section>}
    {page === 'administration' && <section className="administration-grid"><div className="settings-grid"><section className="panel settings-panel"><div className="panel-heading"><div><h2>Add facility</h2><p>Store the real location and receiving conditions.</p></div><Building2 size={17} className="teal" /></div><form className="data-form" onSubmit={(event) => void saveFacility(event)}><label className="field">Facility name<input name="name" required minLength={2} maxLength={160} /></label><label className="field">Facility type<input name="type" required defaultValue="Hospital" /></label><label className="field">Region<input name="region" /></label><label className="toggle"><input name="coldChainStorage" type="checkbox" /> Verified cold-chain storage available</label><button className="button primary" disabled={busy}><Plus size={14} /> Save facility</button></form></section><section className="panel settings-panel"><div className="panel-heading"><div><h2>Add medicine</h2><p>Define catalog unit and supplier lead time.</p></div><PackageCheck size={17} className="teal" /></div><form className="data-form" onSubmit={(event) => void saveMedicine(event)}><label className="field">Medicine name<input name="name" required minLength={2} maxLength={160} /></label><label className="field">Category<input name="category" /></label><label className="field">Stock unit<input name="unit" required placeholder="tablets, vials, packs…" /></label><label className="field">Supplier lead time (days)<input name="leadTime" type="number" min="0" max="365" defaultValue="0" required /></label><label className="toggle"><input name="coldChain" type="checkbox" /> Requires cold-chain handling</label><button className="button primary" disabled={busy}><Plus size={14} /> Save medicine</button></form></section></div><div className="panel full-panel"><div className="panel-heading"><div><h2>Configured facilities</h2><p>{data.facilities.length} records in SQLite</p></div></div>{data.facilities.length ? <table className="data-table"><thead><tr><th>Facility</th><th>Type</th><th>Region</th><th>Cold-chain storage</th></tr></thead><tbody>{data.facilities.map((site) => <tr key={site.id}><td><strong>{site.name}</strong><small>{site.id}</small></td><td>{site.type}</td><td>{site.region || '—'}</td><td>{site.coldChainStorage ? 'Verified' : 'Not recorded'}</td></tr>)}</tbody></table> : <p className="empty-inline">No facilities yet.</p>}</div><div className="panel full-panel"><div className="panel-heading"><div><h2>Medicine catalog</h2><p>{data.medicines.length} records in SQLite</p></div></div>{data.medicines.length ? <table className="data-table"><thead><tr><th>Medicine</th><th>Category</th><th>Unit</th><th>Lead time</th><th>Cold chain</th></tr></thead><tbody>{data.medicines.map((medicine) => <tr key={medicine.id}><td><strong>{medicine.name}</strong><small>{medicine.id}</small></td><td>{medicine.category || '—'}</td><td>{medicine.unit}</td><td>{medicine.leadTime} days</td><td>{medicine.coldChain ? 'Required' : 'No'}</td></tr>)}</tbody></table> : <p className="empty-inline">No medicines yet.</p>}</div></section>}

    <footer className="page-footer"><span><ShieldCheck size={13} /> Advisory support · No patient-specific treatment decisions</span><span>SQLite · revision {data.revision} · live updates enabled</span></footer>
    </div></main>
    {menuOpen && <button className="scrim" aria-label="Close navigation" onClick={() => setMenuOpen(false)} />}
    {dialog && <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) { setDialog(null); setEditing(null) } }}><section className="dialog-panel" role="dialog" aria-modal="true" aria-labelledby="dialog-title"><div className="dialog-heading"><h2 id="dialog-title">{dialog === 'consumption' ? 'Record consumption' : editing ? 'Update batch' : 'Add inventory batch'}</h2><button className="icon-button" aria-label="Close dialog" onClick={() => { setDialog(null); setEditing(null) }}><X size={18} /></button></div>{dialog === 'consumption' ? <form className="data-form" onSubmit={(event) => void saveConsumption(event)}><label className="field">Facility<select name="facilityId" required>{data.facilities.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label><label className="field">Medicine<select name="medicineId" required>{data.medicines.map((medicine) => <option key={medicine.id} value={medicine.id}>{medicine.name}</option>)}</select></label><label className="field">Date<input name="consumedOn" type="date" max={dateInput()} defaultValue={dateInput()} required /></label><label className="field">Quantity used<input name="quantity" type="number" min="1" required /></label><p className="form-hint">Stock is deducted from the earliest-expiring usable batch first.</p><div className="dialog-actions"><button className="button secondary" type="button" onClick={() => setDialog(null)}>Cancel</button><button className="button primary" disabled={busy}>Save consumption</button></div></form> : <form key={editing?.batch.id ?? 'new'} className="data-form" onSubmit={(event) => void saveBatch(event)}>{!editing && <><label className="field">Facility<select name="facilityId" required>{data.facilities.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label><label className="field">Medicine<select name="medicineId" required>{data.medicines.map((medicine) => <option key={medicine.id} value={medicine.id}>{medicine.name}</option>)}</select></label><label className="field">Batch number<input name="batchNumber" required maxLength={100} /></label></>}<label className="field">Quantity<input name="quantity" type="number" min="0" defaultValue={editing?.batch.quantity ?? ''} required /></label><label className="field">Expiry date<input name="expiryDate" type="date" defaultValue={editing?.batch.expiryDate ?? ''} required /></label>{!editing && <><label className="field">Safety stock<input name="safetyStock" type="number" min="0" defaultValue="0" required /></label><label className="field">Committed units<input name="committed" type="number" min="0" defaultValue="0" required /></label><label className="field">Pending incoming units<input name="pending" type="number" min="0" defaultValue="0" required /></label></>}<div className="dialog-actions"><button className="button secondary" type="button" onClick={() => { setDialog(null); setEditing(null) }}>Cancel</button><button className="button primary" disabled={busy}>{editing ? 'Update batch' : 'Save batch'}</button></div></form>}</section></div>}
    {profileOpen && <ProfileDialog profile={profile} onClose={() => setProfileOpen(false)} onSaved={(nextProfile) => { setProfile(nextProfile); notify('Profile saved to Firestore.') }} />}
    {toast && <div role="status" className="toast-message">{toast}</div>}
  </div>
}

function Metric({ icon: Icon, label, value, detail, tone }: { icon: typeof LayoutDashboard; label: string; value: string; detail: string; tone: string }) {
  return <article className="metric-card"><span className={`metric-icon ${tone}`}><Icon size={17} /></span><span className="metric-label">{label}</span><strong>{value}</strong><small>{detail}</small></article>
}

function EmptyState({ title, detail, action, actionLabel }: { title: string; detail: string; action?: () => void; actionLabel?: string }) {
  return <div className="empty-state"><span><Boxes size={20} /></span><strong>{title}</strong><p>{detail}</p>{action && <button className="button secondary" onClick={action}>{actionLabel}</button>}</div>
}

function StockTable({ items, compact = false, procurement = false }: { items: StockItem[]; compact?: boolean; procurement?: boolean }) {
  return <div className="table-scroll"><table className="data-table"><thead><tr><th>Medicine</th><th>Facility</th><th>Available</th><th>Daily use</th><th>Stock cover</th><th>{procurement ? 'Suggested order' : 'Risk status'}</th>{!compact && <th>Expiry / batch</th>}</tr></thead><tbody>{items.length === 0 ? <tr><td className="empty-row" colSpan={compact ? 6 : 7}>No matching database records.</td></tr> : items.map((item) => <tr key={item.id}><td><strong>{item.medicine}</strong><small>{item.category || '—'}</small></td><td>{item.facility}</td><td><strong>{item.stock.toLocaleString()}</strong><small>{item.unit}</small></td><td>{item.dailyDemand === null ? '—' : `${item.dailyDemand} ${item.unit}/day`}</td><td>{item.forecast.daysRemaining === null ? '—' : `${item.forecast.daysRemaining} days`}</td><td>{procurement ? <strong className="order-quantity">{item.forecast.suggestedOrder} {item.unit}</strong> : <span className={`risk-pill risk-${item.forecast.risk.toLowerCase()}`}>{item.forecast.risk}</span>}</td>{!compact && <td>{item.batches[0] ? shortDate(item.batches[0].expiryDate) : '—'}{item.batches[0] && <small>{item.batches[0].batchNumber}</small>}</td>}</tr>)}</tbody></table></div>
}

function BatchTable({ items, onEdit }: { items: StockItem[]; onEdit: (item: StockItem, batch: Batch) => void }) {
  const rows = items.flatMap((item) => item.batches.map((batch) => ({ item, batch })))
  return rows.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Medicine / batch</th><th>Facility</th><th>Batch quantity</th><th>Usable stock</th><th>Demand / cover</th><th>Expiry</th><th>Risk</th><th>Action</th></tr></thead><tbody>{rows.map(({ item, batch }) => <tr key={batch.id}><td><strong>{item.medicine}</strong><small>{batch.batchNumber}</small></td><td>{item.facility}</td><td>{batch.quantity} {item.unit}</td><td>{batch.expired || batch.recalled ? 'Excluded' : `${item.stock} ${item.unit}`}</td><td>{item.dailyDemand === null ? 'History needed' : `${item.dailyDemand}/day · ${item.forecast.daysRemaining ?? '—'}d`}</td><td><span className={`risk-pill ${batch.expired || batch.recalled ? 'risk-critical' : batch.expiryDays <= 30 ? 'risk-watch' : 'risk-safe'}`}>{batch.expired ? 'Expired' : batch.recalled ? 'Recalled' : shortDate(batch.expiryDate)}</span></td><td><span className={`risk-pill risk-${item.forecast.risk.toLowerCase()}`}>{item.forecast.risk}</span></td><td><button className="text-button" onClick={() => onEdit(item, batch)}>Edit batch</button></td></tr>)}</tbody></table></div> : <EmptyState title="No inventory batches yet" detail="Add a batch, import your current stock CSV, or create a catalog and facility first." />
}

function ExpiryTable({ rows, onEdit }: { rows: { item: StockItem; batch: Batch }[]; onEdit: (item: StockItem, batch: Batch) => void }) {
  return <div className="table-scroll"><table className="data-table"><thead><tr><th>Medicine / batch</th><th>Facility</th><th>Quantity</th><th>Expiry date</th><th>Days left</th><th>State</th><th>Action</th></tr></thead><tbody>{rows.map(({ item, batch }) => <tr key={batch.id}><td><strong>{item.medicine}</strong><small>{batch.batchNumber}</small></td><td>{item.facility}</td><td>{batch.quantity} {item.unit}</td><td>{shortDate(batch.expiryDate)}</td><td>{batch.expiryDays}</td><td>{batch.expired ? 'Expired' : batch.recalled ? 'Recalled' : 'Active'}</td><td><button className="text-button" onClick={() => onEdit(item, batch)}>Review batch</button></td></tr>)}</tbody></table></div>
}

function Note({ n, title, children }: { n: string; title: string; children: string }) {
  return <div className="note"><span>{n}</span><div><strong>{title}</strong><p>{children}</p></div></div>
}

function CircleInfo() { return <span className="circle-info">i</span> }
export default App