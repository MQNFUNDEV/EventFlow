import { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, Download, RefreshCw, Search } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { DEFAULT_PARTICIPANT_CATEGORIES, readParticipantCategories, categoryName, type ParticipantCategory } from '../lib/participantCategories'
import './AttendanceManagement.css'
import { DEFAULT_IC_REGION_RULE, isIcRegionEligible, type IcRegionRule } from '../lib/icRegionEligibility'

type Participant = {
  id: string
  participant_code: string
  full_name: string
  email: string | null
  phone: string | null
  ic_number: string | null
  category: string
  is_active: boolean
}
type CheckIn = {
  participant_id: string
  checked_in_at: string
  checked_in_by: string
  check_in_method: 'qr' | 'manual'
}

function formatTime(value: string) {
  return new Intl.DateTimeFormat('en-MY', {
    timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit', hour12: true,
  }).format(new Date(value))
}

function csvCell(value: string | null | undefined) {
  return `"${(value ?? '').replaceAll('"', '""')}"`
}

async function fetchActiveParticipants(): Promise<{ data: Participant[]; error: { message: string } | null }> {
  const rows: Participant[] = []
  let cursor: string | null = null
  for (;;) {
    let query = supabase.from('participants')
      .select('id, participant_code, full_name, email, phone, ic_number, category, is_active')
      .eq('is_active', true).order('id').limit(1000)
    if (cursor) query = query.gt('id', cursor)
    const { data, error } = await query
    if (error) return { data: rows, error }
    const page = (data ?? []) as Participant[]
    rows.push(...page)
    if (page.length < 1000) return { data: rows, error: null }
    cursor = page[page.length - 1].id
  }
}

async function fetchAttendanceRows(): Promise<{ data: CheckIn[]; error: { message: string } | null }> {
  const rows: CheckIn[] = []
  let cursor: string | null = null
  for (;;) {
    let query = supabase.from('attendance')
      .select('participant_id, checked_in_at, checked_in_by, check_in_method')
      .order('participant_id').limit(1000)
    if (cursor) query = query.gt('participant_id', cursor)
    const { data, error } = await query
    if (error) return { data: rows, error }
    const page = (data ?? []) as CheckIn[]
    rows.push(...page)
    if (page.length < 1000) return { data: rows, error: null }
    cursor = page[page.length - 1].participant_id
  }
}

export default function AttendanceManagement() {
  const [participants, setParticipants] = useState<Participant[]>([])
  const [categories, setCategories] = useState<ParticipantCategory[]>(DEFAULT_PARTICIPANT_CATEGORIES)
  const [icRegionRule, setIcRegionRule] = useState<IcRegionRule>(DEFAULT_IC_REGION_RULE)
  const [checkIns, setCheckIns] = useState<CheckIn[]>([])
  const [search, setSearch] = useState('')
  const [currentPage, setCurrentPage] = useState(1)
  const pageSize = 50
  const [category, setCategory] = useState('all')
  const [view, setView] = useState<'all' | 'checked_in' | 'waiting'>('all')
  const [loading, setLoading] = useState(true)
  const [savingId, setSavingId] = useState('')
  const [selectedByCategory, setSelectedByCategory] = useState<Record<string, string[]>>({})
  const [bulkSavingCategory, setBulkSavingCategory] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const loadData = useCallback(async () => {
    const [participantResult, checkInResult] = await Promise.all([
      fetchActiveParticipants(),
      fetchAttendanceRows(),
    ])
    setError('')
    if (participantResult.error) setError(participantResult.error.message)
    else setParticipants(participantResult.data)
    const checkInLoadError = checkInResult.error
    if (checkInLoadError) setError((current) => current ? `${current} ${checkInLoadError.message}` : checkInLoadError.message)
    else setCheckIns(checkInResult.data)
    setLoading(false)
  }, [])

  useEffect(() => {
    let cancelled = false
    void supabase.from('display_state').select('payload').eq('id', 1).maybeSingle().then(({ data }) => {
      if (cancelled) return
      setCategories(readParticipantCategories(data?.payload))
      const payload = data?.payload && typeof data.payload === 'object' ? data.payload as Record<string, unknown> : {}
      const savedRule = payload.ic_region_rule as { enabled?: unknown; allowed_codes?: unknown } | undefined
      const savedCodes = Array.isArray(savedRule?.allowed_codes) ? savedRule.allowed_codes.filter((code): code is string => typeof code === 'string' && /^\d{2}$/.test(code)) : DEFAULT_IC_REGION_RULE.allowed_codes
      setIcRegionRule({ enabled: typeof savedRule?.enabled === 'boolean' ? savedRule.enabled : DEFAULT_IC_REGION_RULE.enabled, allowed_codes: savedCodes.length ? savedCodes : DEFAULT_IC_REGION_RULE.allowed_codes })
    })
    // Start the initial data read independently of Realtime. If the socket is
    // unavailable, operators can still use the Attendance page normally.
    const initialLoadTimer = window.setTimeout(() => {
      if (!cancelled) void loadData()
    }, 0)
    return () => {
      cancelled = true
      window.clearTimeout(initialLoadTimer)
    }
  }, [loadData])

  useEffect(() => {
    let hasSubscribed = false
    let refreshTimer: number | null = null
    const scheduleLoad = () => {
      if (refreshTimer !== null) window.clearTimeout(refreshTimer)
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null
        void loadData()
      }, 300)
    }
    const channel = supabase
      .channel('eventflow-attendance-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'participants' }, () => {
        scheduleLoad()
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance' }, () => {
        scheduleLoad()
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'display_state' }, () => {
        void supabase.from('display_state').select('payload').eq('id', 1).maybeSingle().then(({ data }) => {
          const payload = data?.payload && typeof data.payload === 'object' ? data.payload as Record<string, unknown> : {}
          const savedRule = payload.ic_region_rule as { enabled?: unknown; allowed_codes?: unknown } | undefined
          const savedCodes = Array.isArray(savedRule?.allowed_codes) ? savedRule.allowed_codes.filter((code): code is string => typeof code === 'string' && /^\d{2}$/.test(code)) : DEFAULT_IC_REGION_RULE.allowed_codes
          setIcRegionRule({ enabled: typeof savedRule?.enabled === 'boolean' ? savedRule.enabled : DEFAULT_IC_REGION_RULE.enabled, allowed_codes: savedCodes.length ? savedCodes : DEFAULT_IC_REGION_RULE.allowed_codes })
          setCategories(readParticipantCategories(data?.payload))
        })
      })
      .subscribe((status) => {
        // The initial read is independent; only reconnects need a Realtime refresh.
        if (status === 'SUBSCRIBED') {
          if (hasSubscribed) scheduleLoad()
          hasSubscribed = true
        }
      })

    return () => {
      if (refreshTimer !== null) window.clearTimeout(refreshTimer)
      void supabase.removeChannel(channel)
    }
  }, [loadData])

  // Reconcile attendance and participant records when the Front Desk/Admin
  // tab regains focus, resumes from sleep, or misses a Realtime notification.
  useEffect(() => {
    let lastRefreshAt = 0
    const refreshSharedData = () => {
      if (document.visibilityState !== 'visible') return
      const now = Date.now()
      if (now - lastRefreshAt < 1000) return
      lastRefreshAt = now
      void loadData()
    }
    window.addEventListener('focus', refreshSharedData)
    document.addEventListener('visibilitychange', refreshSharedData)
    const intervalId = window.setInterval(refreshSharedData, 30000)
    return () => {
      window.removeEventListener('focus', refreshSharedData)
      document.removeEventListener('visibilitychange', refreshSharedData)
      window.clearInterval(intervalId)
    }
  }, [loadData])

  const checkInsByParticipant = useMemo(
    () => new Map(checkIns.map((checkIn) => [checkIn.participant_id, checkIn])),
    [checkIns],
  )
  const activeParticipants = useMemo(() => {
    const term = search.trim().toLowerCase()
    return participants.filter((participant) => {
      const checkIn = checkInsByParticipant.get(participant.id)
      const matchesSearch = !term || [participant.full_name, participant.participant_code, participant.ic_number, participant.email, participant.phone]
        .some((field) => field?.toLowerCase().includes(term))
      return matchesSearch && (category === 'all' || participant.category === category) &&
        (view === 'all' || (view === 'checked_in' ? Boolean(checkIn) : !checkIn))
    }).sort((left, right) =>
      left.full_name.localeCompare(right.full_name, undefined, { sensitivity: 'base', numeric: true }) ||
      left.id.localeCompare(right.id),
    )
  }, [participants, checkInsByParticipant, search, category, view])
  const checkedInCount = participants.filter((participant) => checkInsByParticipant.has(participant.id)).length
  const totalPages = Math.max(1, Math.ceil(activeParticipants.length / pageSize))
  const safePage = Math.min(currentPage, totalPages)
  const paginatedParticipants = activeParticipants.slice((safePage - 1) * pageSize, safePage * pageSize)

  const checkInParticipant = useCallback(async (participant: Participant) => {
    setSavingId(participant.id)
    setError('')
    setMessage('')
    const { data: authData, error: authError } = await supabase.auth.getUser()
    if (authError || !authData.user) {
      setError(authError?.message ?? 'Please sign in again before recording attendance.')
      setSavingId('')
      return
    }
    const { error: insertError } = await supabase.from('attendance').insert({
      participant_id: participant.id,
      checked_in_by: authData.user.id,
      check_in_method: 'manual',
    })
    if (insertError) {
      if (insertError.code === '23505') {
        setMessage(`${participant.full_name} is already checked in.`)
        await loadData()
      } else setError(insertError.message)
    } else {
      setMessage(`${participant.full_name} checked in successfully.`)
      const checkIn: CheckIn = { participant_id: participant.id, checked_in_at: new Date().toISOString(), checked_in_by: authData.user.id, check_in_method: 'manual' }
      setCheckIns((current) => current.some((row) => row.participant_id === participant.id) ? current : [checkIn, ...current])
    }
    setSavingId('')
  }, [loadData])

  const pendingByCategory = useMemo(() => {
    const grouped = new Map<string, Participant[]>()
    for (const participant of participants) {
      if (checkInsByParticipant.has(participant.id)) continue
      const rows = grouped.get(participant.category) ?? []
      rows.push(participant)
      grouped.set(participant.category, rows)
    }
    return grouped
  }, [participants, checkInsByParticipant])

  const toggleCategorySelection = (categoryId: string, participantIds: string[]) => {
    setSelectedByCategory((current) => ({
      ...current,
      [categoryId]: current[categoryId]?.length === participantIds.length ? [] : participantIds,
    }))
  }

  const bulkCheckInCategory = async (categoryId: string) => {
    const selectedIds = selectedByCategory[categoryId] ?? []
    const pending = (pendingByCategory.get(categoryId) ?? []).filter((participant) => selectedIds.includes(participant.id))
    if (!pending.length) return
    setBulkSavingCategory(categoryId)
    setError('')
    setMessage('')
    const { data: authData, error: authError } = await supabase.auth.getUser()
    if (authError || !authData.user) {
      setError(authError?.message ?? 'Please sign in again before recording attendance.')
      setBulkSavingCategory('')
      return
    }
    const { error: insertError } = await supabase.from('attendance').upsert(
      pending.map((participant) => ({
        participant_id: participant.id,
        checked_in_by: authData.user.id,
        check_in_method: 'manual' as const,
      })),
      { onConflict: 'participant_id', ignoreDuplicates: true },
    )
    if (insertError) {
      setError(insertError.message)
    } else {
      setMessage(`${pending.length} participant${pending.length === 1 ? '' : 's'} checked in for ${categoryName(categories, categoryId)}.`)
      setSelectedByCategory((current) => ({ ...current, [categoryId]: [] }))
      await loadData()
    }
    setBulkSavingCategory('')
  }

  function exportCsv() {
    const categoryOrder = new Map(categories.map((item, index) => [item.id, index]))
    const orderedParticipants = [...participants].sort((a, b) => {
      const categoryDifference =
        (categoryOrder.get(a.category) ?? Number.MAX_SAFE_INTEGER) -
        (categoryOrder.get(b.category) ?? Number.MAX_SAFE_INTEGER)
      return categoryDifference || a.full_name.localeCompare(b.full_name, 'en', { sensitivity: 'base' })
    })
    const rows = [
      ['Participant code', 'Name', 'Category', 'Email', 'Phone', 'Attendance status', 'Check-in time (MYT)', 'Method'],
      ...orderedParticipants.map((participant) => {
        const checkIn = checkInsByParticipant.get(participant.id)
        return [participant.participant_code, participant.full_name, categoryName(categories, participant.category), participant.email ?? '', participant.phone ?? '', checkIn ? 'Checked in' : 'Not checked in', checkIn ? new Intl.DateTimeFormat('en-MY', { timeZone: 'Asia/Kuala_Lumpur', dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(checkIn.checked_in_at)) : '', checkIn?.check_in_method ?? '']
      }),
    ]
    const csv = `\uFEFF${rows.map((row) => row.map((cell) => csvCell(String(cell))).join(',')).join('\r\n')}`
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `eventflow-attendance-${new Date().toISOString().slice(0, 10)}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="attendance-page">
      <div className="attendance-heading attendance-heading-actions">
          <button className="button-secondary" onClick={() => void loadData()} disabled={loading}><RefreshCw size={16} /> Refresh</button>
          <button className="button-secondary" onClick={exportCsv} disabled={loading || participants.length === 0}><Download size={16} /> Export CSV</button>
      </div>

      {error && <div className="attendance-alert error" role="alert">{error}</div>}
      {message && <div className="attendance-alert success" role="status">{message}</div>}

      <div className="attendance-stats">
        <article><span>Registered participants</span><strong>{participants.length}</strong></article>
        <article><span>Checked in</span><strong>{checkedInCount}</strong></article>
        <article><span>Still expected</span><strong>{participants.length - checkedInCount}</strong></article>
        <article><span>Attendance so far</span><strong>{participants.length ? `${Math.round((checkedInCount / participants.length) * 100)}%` : '0%'}</strong></article>
      </div>

      <section className="panel attendance-list-panel">
        <div className="attendance-toolbar">
          <label className="attendance-search"><Search size={17} /><input value={search} onChange={(event) => { setSearch(event.target.value); setCurrentPage(1) }} placeholder="Search name, code, email or phone" /></label>
          <select aria-label="Filter by category" value={category} onChange={(event) => { setCategory(event.target.value); setCurrentPage(1) }}>
            <option value="all">All categories</option>{categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <select aria-label="Filter by attendance status" value={view} onChange={(event) => { setView(event.target.value as typeof view); setCurrentPage(1) }}>
            <option value="all">Everyone</option><option value="waiting">Not checked in</option><option value="checked_in">Checked in</option>
          </select>
        </div>

        {!loading && (
          <div className="attendance-category-bulk">
            {categories.map((item) => {
              const pending = pendingByCategory.get(item.id) ?? []
              const selected = selectedByCategory[item.id] ?? []
              const allSelected = pending.length > 0 && selected.length === pending.length
              return (
                <div className="attendance-category-bulk-card" key={item.id}>
                  <div className="attendance-category-bulk-info">
                    <strong>{item.name}</strong>
                    <span>{pending.length} awaiting check-in</span>
                  </div>
                  <label className="attendance-select-all">
                    <input type="checkbox" checked={allSelected} disabled={!pending.length || bulkSavingCategory === item.id} onChange={() => toggleCategorySelection(item.id, pending.map((participant) => participant.id))} />
                    Select all
                  </label>
                  <button type="button" className="button-primary attendance-bulk-checkin" disabled={!selected.length || bulkSavingCategory === item.id} onClick={() => void bulkCheckInCategory(item.id)}>
                    {bulkSavingCategory === item.id ? 'Checking in…' : `Check in selected (${selected.length})`}
                  </button>
                </div>
              )
            })}
          </div>
        )}
        {loading ? <p className="attendance-empty">Loading attendance…</p> : activeParticipants.length === 0 ? <p className="attendance-empty">No participants match these filters.</p> : (
          <div className="attendance-table-wrap"><table className="attendance-table">
            <thead><tr><th>Participant / IC</th><th>Category</th><th>Status</th><th>Arrival time</th><th><span className="sr-only">Action</span></th></tr></thead>
            <tbody>{paginatedParticipants.slice(0, pageSize).map((participant) => {
              const checkIn = checkInsByParticipant.get(participant.id)
              return <tr key={participant.id}>
                <td>
                  <strong className={icRegionRule.enabled && !isIcRegionEligible(participant.ic_number, icRegionRule.allowed_codes) ? 'attendance-ic-ineligible' : undefined}>{participant.full_name}</strong>
                  <small className="attendance-participant-code">{participant.participant_code}</small>
                  <small className={icRegionRule.enabled && !isIcRegionEligible(participant.ic_number, icRegionRule.allowed_codes) ? 'attendance-ic-number attendance-ic-ineligible' : 'attendance-ic-number'}>IC: {participant.ic_number || 'Not provided'}</small>
                </td>
                <td className="attendance-capitalize">{categoryName(categories, participant.category)}</td>
                <td><span className={`attendance-badge ${checkIn ? 'checked' : 'waiting'}`}>{checkIn ? 'Checked in' : 'Expected'}</span></td>
                <td>{checkIn ? formatTime(checkIn.checked_in_at) : '—'}</td>
                <td>{checkIn ? <span className="attendance-recorded"><Check size={15} /> Recorded</span> : <button className="button-primary attendance-checkin" onClick={() => void checkInParticipant(participant)} disabled={savingId === participant.id}>{savingId === participant.id ? 'Saving…' : 'Check in'}</button>}</td>
              </tr>
            })}</tbody>
          </table></div>
        )}
        {!loading && activeParticipants.length > 0 && (
          <div className="attendance-pagination">
            <span>Showing {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, activeParticipants.length)} of {activeParticipants.length}</span>
            <div>
              <button type="button" className="button-secondary" onClick={() => setCurrentPage(1)} disabled={safePage === 1}>First</button>
              <button type="button" className="button-secondary" onClick={() => setCurrentPage((page) => Math.max(1, page - 1))} disabled={safePage === 1}>Previous</button>
              <span>Page {safePage} of {totalPages}</span>
              <button type="button" className="button-secondary" onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))} disabled={safePage === totalPages}>Next</button>
              <button type="button" className="button-secondary" onClick={() => setCurrentPage(totalPages)} disabled={safePage === totalPages}>Last</button>
            </div>
          </div>
        )}
      </section>
      <p className="attendance-footnote">Export creates a CSV file on this device that can be opened in Excel or Google Sheets. Check-in is recorded in EventFlow.</p>
    </div>
  )
}
