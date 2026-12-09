import { useEffect, useState, useMemo, useRef } from 'react'
import { useSelector } from 'react-redux'
import type { RootState } from '@/store'
import api from '@/api/client'
import { getErrorMessage } from '@/utils/errors'
import { inp, Field } from './master-data/LaboratoriesPage'
import { Drawer, DrawerFooter } from '@/components/Drawer'
import { toast } from '@/components/Toast'
import Barcode from 'react-barcode'

// ── Types ─────────────────────────────────────────────────────────────────────
interface CheckpointParam {
  parameterId:   number
  parameterName: string
  parameterCode: string
  uom:           string | null
  dataType:      string
  alertMin?:     number | null
  alertMax?:     number | null
  actionMin?:    number | null
  actionMax?:    number | null
}

type LimitTier = 'ok' | 'alert' | 'action' | 'none'

function checkLimits(value: string, p: CheckpointParam): LimitTier {
  const n = parseFloat(value)
  if (isNaN(n)) return 'none'
  const hasAction = p.actionMin != null || p.actionMax != null
  const hasAlert  = p.alertMin  != null || p.alertMax  != null
  if (hasAction) {
    const outAction = (p.actionMin != null && n < p.actionMin) || (p.actionMax != null && n > p.actionMax)
    if (outAction) return 'action'
  }
  if (hasAlert) {
    const outAlert = (p.alertMin != null && n < p.alertMin) || (p.alertMax != null && n > p.alertMax)
    if (outAlert) return 'alert'
  }
  return (hasAction || hasAlert) ? 'ok' : 'none'
}

const TIER_STYLE: Record<LimitTier, { border: string; background: string; badge?: string }> = {
  ok:     { border: '#16a34a', background: '#f0fdf4', badge: '✓ Within limits' },
  alert:  { border: '#f59e0b', background: '#fffbeb', badge: '⚠ Alert limit' },
  action: { border: '#dc2626', background: '#fef2f2', badge: '🔴 Action limit!' },
  none:   { border: '#d1d5db', background: '#fff' },
}

interface Checkpoint {
  checkpointId:         number
  checkpointCode:       string
  triggerMode:          string
  checkpointType:       string
  shiftIntervalHrs:     number | null
  isActive:             boolean
  locationCount:        number
  timeSlots?:           string | null
  parameters:           CheckpointParam[]
  executedTodaySlots:   string[]
  executedSlotBreaches: Record<string, string>  // slotLabel → "alert"|"action"
  category:                string
  systemName:              string | null
  location?:               string | null
  scheduledDate:           string | null
  executedSlotRowIds:      Record<string, number>   // slotLabel → rowId (latest execution)
  executedSlotQaStatus:    Record<string, string>   // slotLabel → "Pending"|"Approved"|"Rejected"
}

interface EmSampleDto {
  emSampleId:        number
  sampleNumber:      string
  checkpointId:      number
  checkpointCode:    string
  systemName:        string | null
  location:          string | null
  slotLabel:         string
  samplingDate:      string
  status:            string
  collectedAt:       string | null
  collectedBy:       string | null
  receivedAt:        string | null
  assignedAnalyst:   string | null
  resultStatus:      string | null
  investigationStatus: string | null
  investigationNotes:  string | null
  expiresAt:         string
  createdAt:         string
  createdBy:         string
}

// ── Date helpers ──────────────────────────────────────────────────────────────
function toDateStr(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const dy = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${dy}`
}

function getWeekDays(anchor: string): Date[] {
  const anchorDate = new Date(anchor + 'T12:00:00')
  const dow = anchorDate.getDay()
  const monday = new Date(anchorDate)
  monday.setDate(anchorDate.getDate() - ((dow + 6) % 7))
  const days: Date[] = []
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday)
    d.setDate(monday.getDate() + i)
    days.push(d)
  }
  return days
}

const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

function parseSlots(raw: string | null | undefined): string[] {
  if (!raw) return []
  try { return JSON.parse(raw) } catch { return [] }
}

type CellState = 'done' | 'done-alert' | 'done-action' | 'overdue' | 'due' | 'upcoming' | 'empty'

function getCellState(
  slot: string, viewDate: string, executedSlots: string[],
  todayStr: string, breaches?: Record<string, string>
): CellState {
  if (executedSlots.includes(slot)) {
    const breach = breaches?.[slot]
    if (breach === 'action') return 'done-action'
    if (breach === 'alert')  return 'done-alert'
    return 'done'
  }
  if (viewDate < todayStr) return 'overdue'
  if (viewDate > todayStr) return 'upcoming'
  // today: live time check
  const now = new Date()
  const [h, m] = slot.split(':').map(Number)
  const slotDt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m)
  const diffMin = (now.getTime() - slotDt.getTime()) / 60000
  if (Math.abs(diffMin) <= 30) return 'due'
  if (diffMin > 30) return 'overdue'
  return 'upcoming'
}

const CELL_CFG: Record<CellState, { bg: string; color: string; border: string; label: string; clickable: boolean }> = {
  done:        { bg: '#d1fae5', color: '#065f46', border: '#6ee7b7', label: '✓ Done',    clickable: false },
  'done-alert':  { bg: '#fffbeb', color: '#92400e', border: '#fcd34d', label: '⚠ Done',  clickable: false },
  'done-action': { bg: '#fef2f2', color: '#991b1b', border: '#fca5a5', label: '🔴 Done', clickable: false },
  overdue:     { bg: '#fff7ed', color: '#9a3412', border: '#fdba74', label: '⚠ Due',     clickable: true  },
  due:         { bg: '#dbeafe', color: '#1e40af', border: '#93c5fd', label: '● Due Now', clickable: true  },
  upcoming:    { bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe', label: '📅 Sched.',  clickable: false },
  empty:       { bg: 'transparent', color: '#d1d5db', border: 'transparent', label: '',  clickable: false },
}

// ── Main Page ─────────────────────────────────────────────────────────────────
export default function CheckpointExecutionPage() {
  const todayStr = toDateStr(new Date())
  const [viewDate, setViewDate]         = useState(todayStr)
  const [checkpoints, setCheckpoints]   = useState<Checkpoint[]>([])
  const [loading, setLoading]           = useState(false)
  const [category, setCategory]         = useState<'all' | 'em' | 'batch'>('all')
  const role = useSelector((state: RootState) => state.auth.role ?? '')

  // Execute drawer state
  const [execFor, setExecFor]           = useState<{ checkpoint: Checkpoint; slotLabel: string } | null>(null)
  const [execForm, setExecForm]         = useState({ password: '', meaning: 'I confirm this time-based checkpoint has been performed', reason: '' })
  const [execReadings, setExecReadings] = useState<Record<number, string>>({})
  const [execSaving, setExecSaving]     = useState(false)
  const [execError, setExecError]       = useState('')
  const [execSamples, setExecSamples]   = useState<{ sampleId: number; sampleNumber: string; materialName: string; lotNumber: string }[]>([])
  const [execSampleId, setExecSampleId] = useState<number | null>(null)

  // QA slot-level review drawer state
  const [reviewFor, setReviewFor]           = useState<{ cp: Checkpoint; slot: string; rowId: number } | null>(null)
  const [reviewReadings, setReviewReadings] = useState<{ parameterId: number; parameterName: string; parameterCode: string; uom: string | null; value: string }[]>([])
  const [reviewForm, setReviewForm]         = useState({ password: '', meaning: 'QA review — 21 CFR Part 11', comments: '' })
  const [reviewSaving, setReviewSaving]     = useState(false)
  const [reviewError, setReviewError]       = useState('')
  const isReviewer = role === 'Admin' || role === 'QA'

  // Generate EM Samples state
  const [generating, setGenerating]           = useState(false)
  const [generatedSamples, setGeneratedSamples] = useState<EmSampleDto[]>([])
  const [showBarcodeModal, setShowBarcodeModal] = useState(false)

  // EM Samples panel state
  const [showEmPanel, setShowEmPanel]         = useState(false)
  const [emSamples, setEmSamples]             = useState<EmSampleDto[]>([])
  const [emSamplesLoading, setEmSamplesLoading] = useState(false)
  const [emStatusSaving, setEmStatusSaving]   = useState<number | null>(null)

  // Re-sample state
  const [resampleLoading, setResampleLoading] = useState<string | null>(null)

  // Schedule view state
  const [showSchedule, setShowSchedule] = useState(false)
  const [scheduleRange, setScheduleRange] = useState<30 | 60 | 90>(90)

  // Traceability drawer state
  const [traceFor, setTraceFor]       = useState<Checkpoint | null>(null)
  const [traceLog, setTraceLog]       = useState<{ slotLabel: string; readings: { parameterId: number; parameterName: string; parameterCode: string; uom: string | null; value: string }[] }[]>([])
  const [traceLoading, setTraceLoading] = useState(false)

  const printRef = useRef<HTMLDivElement>(null)

  const weekDays = useMemo(() => getWeekDays(viewDate), [viewDate])

  async function load() {
    setLoading(true)
    try {
      const dateParam = viewDate !== todayStr ? `&date=${viewDate}` : ''
      const r = await api.get(`/checkpoints?triggerMode=TimeBased${dateParam}`)
      setCheckpoints(r.data.filter((c: Checkpoint) => c.isActive))
    } catch { toast('Failed to load checkpoints', 'error') }
    finally { setLoading(false) }
  }

  useEffect(() => { load() }, [viewDate])

  const filtered = checkpoints.filter(c => {
    if (category === 'em')    return c.category === 'Environmental'
    if (category === 'batch') return c.category !== 'Environmental'
    return true
  })

  const allSlots = useMemo(() => {
    const set = new Set<string>()
    filtered.forEach(c => parseSlots(c.timeSlots).forEach(s => set.add(s)))
    return Array.from(set).sort()
  }, [filtered])

  function navigateWeek(dir: number) {
    const d = new Date(viewDate + 'T12:00:00')
    d.setDate(d.getDate() + dir * 7)
    setViewDate(toDateStr(d))
  }

  async function openExecute(cp: Checkpoint, slot: string) {
    setExecFor({ checkpoint: cp, slotLabel: slot })
    setExecForm({ password: '', meaning: 'I confirm this time-based checkpoint has been performed', reason: '' })
    setExecReadings({})
    setExecError('')
    setExecSampleId(null)
    setExecSamples([])
    try {
      const r = await api.get(`/checkpoints/${cp.checkpointId}/linked-samples`)
      setExecSamples(r.data)
    } catch { /* non-critical */ }
  }

  async function handleExecute(e: React.FormEvent) {
    e.preventDefault()
    if (!execFor) return
    setExecSaving(true); setExecError('')
    try {
      const readingsList = Object.entries(execReadings)
        .filter(([, v]) => v.trim() !== '')
        .map(([parameterId, value]) => ({ parameterId: Number(parameterId), value }))
      await api.post(`/checkpoints/${execFor.checkpoint.checkpointId}/execute`, {
        slotLabel: execFor.slotLabel,
        password:  execForm.password,
        meaning:   execForm.meaning,
        reason:    execForm.reason,
        readings:  readingsList,
        sampleId:  execSampleId ?? undefined,
      })
      toast(`${execFor.checkpoint.checkpointCode} @ ${execFor.slotLabel} recorded ✓`, 'success')
      setExecFor(null)
      load()
    } catch (err) {
      const msg = getErrorMessage(err, 'Execution failed')
      setExecError(msg); toast(msg, 'error')
    }
    finally { setExecSaving(false) }
  }

  async function openQaReview(cp: Checkpoint, slot: string) {
    const rowId = cp.executedSlotRowIds[slot]
    if (!rowId) return
    setReviewFor({ cp, slot, rowId })
    setReviewReadings([])
    setReviewForm({ password: '', meaning: 'QA review — 21 CFR Part 11', comments: '' })
    setReviewError('')
    try {
      const r = await api.get(`/checkpoints/${cp.checkpointId}/process-log?date=${viewDate}`)
      const row = r.data.find((x: { slotLabel: string; readings: typeof reviewReadings }) => x.slotLabel === slot)
      setReviewReadings(row?.readings ?? [])
    } catch { /* non-critical — readings are display-only */ }
  }

  async function handleReview(e: React.MouseEvent<HTMLButtonElement>, status: 'Approved' | 'Rejected') {
    e.preventDefault()
    if (!reviewFor) return
    setReviewSaving(true); setReviewError('')
    try {
      await api.post(`/checkpoints/${reviewFor.cp.checkpointId}/execute/${reviewFor.rowId}/qa-review`, {
        status,
        password: reviewForm.password,
        meaning:  reviewForm.meaning,
        comments: reviewForm.comments || null,
      })
      toast(`${reviewFor.cp.checkpointCode} @ ${reviewFor.slot} ${status === 'Approved' ? 'approved ✓' : 'rejected'}`,
        status === 'Approved' ? 'success' : 'error')
      setReviewFor(null)
      load()
    } catch (err) {
      const msg = getErrorMessage(err, 'Review failed')
      setReviewError(msg); toast(msg, 'error')
    } finally { setReviewSaving(false) }
  }

  // Generate EM Samples for selected date
  async function handleGenerate() {
    setGenerating(true)
    try {
      const r = await api.post(`/em-samples/generate?date=${viewDate}`)
      const count = r.data.created ?? 0
      if (count === 0) {
        toast(`No new EM samples to generate for ${viewDate} — all already exist or no checkpoints due`, 'error')
      } else {
        toast(`${count} EM sample(s) generated for ${viewDate} ✓`, 'success')
        const sr = await api.get(`/em-samples?from=${viewDate}&to=${viewDate}`)
        setGeneratedSamples(sr.data)
        setShowBarcodeModal(true)
        load()
      }
    } catch (err) {
      toast(getErrorMessage(err, 'Generate failed'), 'error')
    } finally {
      setGenerating(false)
    }
  }

  // Load EM samples for the panel
  async function loadEmSamples() {
    setEmSamplesLoading(true)
    try {
      const r = await api.get(`/em-samples?from=${viewDate}&to=${viewDate}`)
      setEmSamples(r.data)
    } catch { toast('Failed to load EM samples', 'error') }
    finally { setEmSamplesLoading(false) }
  }

  async function openEmPanel() {
    setShowEmPanel(true)
    await loadEmSamples()
  }

  // Status transition: Scheduled → Collected → ReceivedByLab → ResultsApproved
  async function handleEmStatusTransition(sample: EmSampleDto) {
    setEmStatusSaving(sample.emSampleId)
    try {
      if (sample.status === 'Scheduled') {
        await api.patch(`/em-samples/${sample.emSampleId}/collect`)
        toast(`${sample.sampleNumber} → Collected ✓`, 'success')
      } else if (sample.status === 'Collected') {
        await api.patch(`/em-samples/${sample.emSampleId}/receive`, {})
        toast(`${sample.sampleNumber} → Received by Lab ✓`, 'success')
      }
      await loadEmSamples()
    } catch (err) {
      toast(getErrorMessage(err, 'Status update failed'), 'error')
    } finally {
      setEmStatusSaving(null)
    }
  }

  // Print barcode labels
  function handlePrintBarcodes() {
    const printContents = printRef.current?.innerHTML
    if (!printContents) return
    const w = window.open('', '_blank')
    if (!w) return
    w.document.write(`
      <html><head><title>EM Sample Labels</title>
      <style>
        body { font-family: monospace; margin: 0; }
        .label { display: inline-block; border: 1px solid #ccc; padding: 8px 12px; margin: 6px; vertical-align: top; text-align: center; page-break-inside: avoid; }
        .label-code { font-size: 11px; font-weight: bold; margin-bottom: 2px; }
        .label-loc  { font-size: 10px; color: #555; }
        .label-exp  { font-size: 9px; color: #c00; margin-top: 2px; }
        @media print { body { margin: 10mm; } }
      </style></head><body>${printContents}</body></html>`)
    w.document.close()
    w.focus()
    w.print()
  }

  // ── PDF detailed report ───────────────────────────────────────────────────
  function printDetailedReport(cps: Checkpoint[], date: string, samples: EmSampleDto[]) {
    const STATUS_COLOR: Record<string, string> = {
      Approved: '#065f46', Rejected: '#991b1b', Pending: '#92400e',
    }
    const BREACH_COLOR: Record<string, string> = { action: '#dc2626', alert: '#d97706' }
    const rows = cps.map(cp => {
      const slotEntries = Object.keys({ ...Object.fromEntries(cp.executedTodaySlots.map(s => [s, true])) })
      const allSlots = Array.from(new Set([...cp.executedTodaySlots]))
      const cpSamples = samples.filter(s => s.checkpointId === cp.checkpointId)
      return `
        <div class="cp-block">
          <div class="cp-header">
            <span class="cp-code">${cp.checkpointCode}</span>
            <span class="cp-cat">${cp.category}</span>
            ${cp.systemName ? `<span class="cp-sys">🌿 ${cp.systemName}</span>` : ''}
            ${cp.location ? `<span class="cp-loc">📍 ${cp.location}</span>` : ''}
          </div>
          <table class="params-table">
            <thead><tr><th>Parameter</th><th>Code</th><th>Spec Min</th><th>Spec Max</th><th>Alert Min</th><th>Alert Max</th><th>UoM</th></tr></thead>
            <tbody>
              ${cp.parameters.map(p => `<tr>
                <td>${p.parameterName}</td><td class="mono">${p.parameterCode}</td>
                <td class="num">${p.specMin ?? '—'}</td><td class="num">${p.specMax ?? '—'}</td>
                <td class="num">${p.alertMin ?? '—'}</td><td class="num">${p.alertMax ?? '—'}</td>
                <td>${p.uom ?? '—'}</td>
              </tr>`).join('')}
            </tbody>
          </table>
          ${allSlots.length > 0 ? `
          <table class="slots-table">
            <thead><tr><th>Slot</th><th>Status</th><th>Breach</th><th>QA Status</th>${cpSamples.length > 0 ? '<th>EM Sample</th>' : ''}</tr></thead>
            <tbody>
              ${allSlots.map(slot => {
                const qaStatus = cp.executedSlotQaStatus[slot] ?? 'Pending'
                const breach = cp.executedSlotBreaches[slot]
                const sample = cpSamples.find(s => s.slotLabel === slot)
                return `<tr>
                  <td class="mono">${slot}</td>
                  <td class="done">✓ Recorded</td>
                  <td style="color:${breach ? BREACH_COLOR[breach] : '#15803d'};font-weight:700">${breach ? (breach === 'action' ? '🔴 Action Limit' : '⚠ Alert Limit') : '✓ Within Limits'}</td>
                  <td style="color:${STATUS_COLOR[qaStatus] ?? '#6b7280'};font-weight:700">${qaStatus === 'Approved' ? '✓ Approved' : qaStatus === 'Rejected' ? '✗ Rejected' : '● Pending'}</td>
                  ${cpSamples.length > 0 ? `<td class="mono">${sample ? `${sample.sampleNumber} (${sample.status})` : '—'}</td>` : ''}
                </tr>`
              }).join('')}
            </tbody>
          </table>` : '<p class="no-data">No slots recorded for this date.</p>'}
        </div>`
    }).join('')

    const html = `<!DOCTYPE html><html><head><title>Checkpoint Report — ${date}</title>
    <style>
      body { font-family: Arial, sans-serif; font-size: 12px; color: #111; padding: 24px; }
      h1 { font-size: 18px; margin: 0 0 4px; } .subtitle { color: #6b7280; font-size: 12px; margin-bottom: 20px; }
      .cp-block { border: 1px solid #e5e7eb; border-radius: 8px; padding: 12px 16px; margin-bottom: 16px; page-break-inside: avoid; }
      .cp-header { display: flex; gap: 10px; align-items: center; margin-bottom: 8px; flex-wrap: wrap; }
      .cp-code { font-weight: 800; font-size: 13px; }
      .cp-cat { background: #eff6ff; color: #1d4ed8; padding: 1px 7px; border-radius: 4px; font-size: 10px; font-weight: 700; }
      .cp-sys { background: #d1fae5; color: #065f46; padding: 1px 7px; border-radius: 4px; font-size: 10px; font-weight: 700; }
      .cp-loc { color: #6b7280; font-size: 11px; }
      table { width: 100%; border-collapse: collapse; margin-bottom: 8px; font-size: 11px; }
      th { background: #f8fafc; padding: 5px 8px; text-align: left; color: #6b7280; font-weight: 600; border-bottom: 1px solid #e5e7eb; }
      td { padding: 5px 8px; border-bottom: 1px solid #f1f5f9; }
      .mono { font-family: monospace; } .num { text-align: right; } .done { color: #15803d; font-weight: 700; }
      .no-data { color: #9ca3af; font-style: italic; font-size: 11px; margin: 4px 0; }
      .summary { display: flex; gap: 16px; margin-bottom: 20px; }
      .stat { text-align: center; padding: 8px 16px; border-radius: 8px; }
      @media print { body { padding: 12px; } }
    </style></head><body>
    <h1>Checkpoint Execution Report</h1>
    <div class="subtitle">Date: <strong>${date}</strong> &nbsp;|&nbsp; Generated: ${new Date().toLocaleString('en-GB')} &nbsp;|&nbsp; Checkpoints: ${cps.length}</div>
    ${rows}
    </body></html>`

    const win = window.open('', '_blank', 'width=960,height=750')
    if (!win) return
    win.document.write(html)
    win.document.close()
    win.focus()
    setTimeout(() => win.print(), 600)
  }

  // Traceability: load process log for a checkpoint on the current date
  async function openTrace(cp: Checkpoint) {
    setTraceFor(cp)
    setTraceLoading(true)
    setTraceLog([])
    try {
      const r = await api.get(`/checkpoints/${cp.checkpointId}/process-log?date=${viewDate}`)
      setTraceLog(r.data ?? [])
    } catch { /* non-critical */ }
    finally { setTraceLoading(false) }
    // Also load EM samples if not yet loaded
    if (emSamples.length === 0) await loadEmSamples()
  }

  // Re-sample: generate a new EM sample for a specific checkpoint on a specific date
  async function handleResample(cp: Checkpoint) {
    setResampleLoading(cp.checkpointCode)
    try {
      const r = await api.post(`/em-samples/generate?date=${viewDate}`)
      const count = r.data.created ?? 0
      toast(count > 0 ? `New EM sample queued for ${cp.checkpointCode} ✓` : 'Sample already exists for this date', count > 0 ? 'success' : 'error')
      load()
    } catch (err) {
      toast(getErrorMessage(err, 'Re-sample failed'), 'error')
    } finally {
      setResampleLoading(null)
    }
  }

  // Summary stats
  const totalSlots   = filtered.reduce((acc, c) => acc + parseSlots(c.timeSlots).length, 0)
  const doneSlots    = filtered.reduce((acc, c) => acc + c.executedTodaySlots.length, 0)
  const overdueCount = filtered.reduce((acc, c) =>
    acc + parseSlots(c.timeSlots).filter(s => getCellState(s, viewDate, c.executedTodaySlots, todayStr) === 'overdue').length, 0)

  const viewDateDisplay = new Date(viewDate + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })

  return (
    <div>
      {/* Header */}
      <div style={{ marginBottom: 20 }}>
        <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800, color: '#0f172a' }}>
          Checkpoint Timeline
        </h2>
        <p style={{ margin: '4px 0 0', fontSize: 13, color: '#6b7280' }}>
          Time-based checkpoint schedule — click any due cell to record
        </p>
      </div>

      {/* Date navigation */}
      <div style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 12, padding: '16px 20px', marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14, flexWrap: 'wrap' }}>
          <button onClick={() => navigateWeek(-1)}
            style={{ padding: '7px 16px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#f9fafb', cursor: 'pointer', fontWeight: 600, fontSize: 13, color: '#374151' }}>
            ‹ Prev
          </button>
          <span style={{ fontWeight: 700, fontSize: 15, color: '#0f172a', flex: 1, textAlign: 'center', minWidth: 180 }}>
            {viewDateDisplay}
          </span>
          <button onClick={() => navigateWeek(1)}
            style={{ padding: '7px 16px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#f9fafb', cursor: 'pointer', fontWeight: 600, fontSize: 13, color: '#374151' }}>
            Next ›
          </button>
          <button onClick={() => setViewDate(todayStr)}
            style={{
              padding: '7px 18px', borderRadius: 8, fontWeight: 700, fontSize: 13, cursor: 'pointer', border: '1.5px solid',
              background: viewDate === todayStr ? '#3b82f6' : '#fff',
              color: viewDate === todayStr ? '#fff' : '#3b82f6',
              borderColor: '#3b82f6',
            }}>
            Today
          </button>
          <input
            type="date"
            value={viewDate}
            onChange={e => e.target.value && setViewDate(e.target.value)}
            title="Jump to date"
            style={{
              padding: '6px 10px', borderRadius: 8, border: '1px solid #e5e7eb',
              background: '#f9fafb', cursor: 'pointer', fontSize: 13, color: '#374151',
              fontFamily: 'inherit',
            }}
          />
          <button onClick={load}
            style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#f9fafb', cursor: 'pointer', fontSize: 12, color: '#6b7280' }}>
            ↺
          </button>
        </div>

        {/* Week strip */}
        <div style={{ display: 'flex', gap: 4 }}>
          {weekDays.map((d, i) => {
            const ds = toDateStr(d)
            const isSelected = ds === viewDate
            const isToday    = ds === todayStr
            return (
              <button key={ds} onClick={() => setViewDate(ds)}
                style={{
                  flex: 1, padding: '8px 4px', borderRadius: 8, cursor: 'pointer', textAlign: 'center',
                  border: `1.5px solid ${isSelected ? '#3b82f6' : isToday ? '#93c5fd' : '#e5e7eb'}`,
                  background: isSelected ? '#3b82f6' : isToday ? '#eff6ff' : '#f9fafb',
                  color: isSelected ? '#fff' : isToday ? '#1d4ed8' : '#374151',
                  transition: 'all 0.1s',
                }}>
                <div style={{ fontSize: 10, fontWeight: 600 }}>{DAY_LABELS[i]}</div>
                <div style={{ fontSize: 15, fontWeight: 800, marginTop: 1 }}>{d.getDate()}</div>
              </button>
            )
          })}
        </div>
      </div>

      {/* Overdue / due-today alert banner */}
      {viewDate === todayStr && overdueCount > 0 && (
        <div style={{
          background: '#fff7ed', border: '1px solid #fdba74', borderRadius: 10,
          padding: '10px 16px', marginBottom: 14, display: 'flex', alignItems: 'center', gap: 10, fontSize: 13,
        }}>
          <span style={{ fontSize: 18 }}>⚠️</span>
          <span style={{ color: '#9a3412', fontWeight: 700 }}>
            {overdueCount} overdue slot{overdueCount !== 1 ? 's' : ''} — collect samples and record readings now
          </span>
        </div>
      )}

      {/* Category tabs + Stats + Action buttons */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 2, background: '#f1f5f9', borderRadius: 10, padding: 3 }}>
          {([['all', 'All'], ['em', 'Environmental (EM)'], ['batch', 'Batch Parameters']] as const).map(([val, label]) => (
            <button key={val} onClick={() => setCategory(val)}
              style={{
                padding: '6px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 12,
                background: category === val ? '#fff' : 'transparent',
                color: category === val ? '#0f172a' : '#6b7280',
                fontWeight: category === val ? 700 : 500,
                boxShadow: category === val ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
                transition: 'all 0.1s',
              }}>
              {label}
            </button>
          ))}
        </div>

        {/* EM action buttons */}
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            onClick={handleGenerate}
            disabled={generating}
            title={`Generate EM samples for ${viewDate}`}
            style={{
              padding: '7px 14px', borderRadius: 8, border: '1.5px solid #059669',
              background: generating ? '#d1fae5' : '#ecfdf5', color: '#065f46',
              fontSize: 12, fontWeight: 700, cursor: generating ? 'not-allowed' : 'pointer',
              display: 'flex', alignItems: 'center', gap: 5,
            }}>
            {generating ? '⏳' : '⚗️'} {generating ? 'Generating…' : 'Generate Samples'}
          </button>
          <button
            onClick={openEmPanel}
            title="View EM sample statuses and transitions"
            style={{
              padding: '7px 14px', borderRadius: 8, border: '1.5px solid #0284c7',
              background: '#f0f9ff', color: '#0369a1',
              fontSize: 12, fontWeight: 700, cursor: 'pointer',
              display: 'flex', alignItems: 'center', gap: 5,
            }}>
            🧪 EM Samples
          </button>
          <button
            onClick={() => printDetailedReport(checkpoints, viewDate, emSamples)}
            title="Generate detailed PDF report with readings, QA status and breaches"
            style={{
              padding: '7px 14px', borderRadius: 8, border: '1.5px solid #6b7280',
              background: '#f9fafb', color: '#374151',
              fontSize: 12, fontWeight: 700, cursor: 'pointer',
              display: 'flex', alignItems: 'center', gap: 5,
            }}>
            🖨 PDF
          </button>
          <button
            onClick={() => setShowSchedule(true)}
            title="View upcoming checkpoint schedule for next 3 months"
            style={{
              padding: '7px 14px', borderRadius: 8, border: '1.5px solid #7c3aed',
              background: '#f5f3ff', color: '#5b21b6',
              fontSize: 12, fontWeight: 700, cursor: 'pointer',
              display: 'flex', alignItems: 'center', gap: 5,
            }}>
            📅 Schedule
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8, marginLeft: 'auto' }}>
          {[
            { label: 'Total Slots', value: totalSlots,   color: '#0369a1', bg: '#f0f9ff', border: '#bae6fd' },
            { label: 'Done',        value: doneSlots,    color: '#15803d', bg: '#f0fdf4', border: '#bbf7d0' },
            { label: 'Overdue',     value: overdueCount, color: '#9a3412', bg: '#fff7ed', border: '#fed7aa' },
          ].map(s => (
            <div key={s.label} style={{ padding: '6px 14px', borderRadius: 8, background: s.bg, border: `1px solid ${s.border}`, textAlign: 'center', minWidth: 72 }}>
              <div style={{ fontSize: 18, fontWeight: 800, color: s.color }}>{s.value}</div>
              <div style={{ fontSize: 10, fontWeight: 600, color: s.color }}>{s.label}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Timeline grid */}
      {loading ? (
        <div style={{ textAlign: 'center', padding: '60px 0', color: '#9ca3af', fontSize: 14 }}>
          Loading timeline…
        </div>
      ) : filtered.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '60px 0', color: '#9ca3af' }}>
          <div style={{ fontSize: 36, marginBottom: 10 }}>📅</div>
          <p style={{ margin: 0, fontSize: 14 }}>No active time-based checkpoints found.</p>
        </div>
      ) : (
        <div style={{ overflowX: 'auto', background: '#fff', border: '1px solid #e5e7eb', borderRadius: 12, boxShadow: '0 1px 4px rgba(0,0,0,0.04)' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 500 }}>
            <thead>
              <tr style={{ background: '#f8fafc' }}>
                <th style={{
                  padding: '12px 16px', textAlign: 'left', fontSize: 11, fontWeight: 700,
                  color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em',
                  borderBottom: '2px solid #e5e7eb', minWidth: 170,
                  position: 'sticky', left: 0, background: '#f8fafc', zIndex: 2,
                }}>
                  Checkpoint
                </th>
                {allSlots.map(slot => (
                  <th key={slot} style={{
                    padding: '12px 10px', textAlign: 'center', fontSize: 12, fontWeight: 700,
                    color: '#374151', borderBottom: '2px solid #e5e7eb', minWidth: 95,
                  }}>
                    {slot}
                  </th>
                ))}
                <th style={{
                  padding: '12px 10px', textAlign: 'center', fontSize: 11, fontWeight: 700,
                  color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.05em',
                  borderBottom: '2px solid #e5e7eb', minWidth: 80,
                }}>
                  Progress
                </th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((cp, idx) => {
                const cpSlots  = parseSlots(cp.timeSlots)
                const done     = cp.executedTodaySlots.length
                const total    = cpSlots.length
                const allDone  = done === total && total > 0
                const rowBg    = idx % 2 === 0 ? '#fff' : '#fafafa'

                return (
                  <tr key={cp.checkpointId} style={{ borderBottom: '1px solid #f1f5f9', background: rowBg }}>
                    {/* Checkpoint label */}
                    <td style={{
                      padding: '10px 16px', position: 'sticky', left: 0, background: rowBg,
                      zIndex: 1, borderRight: '1px solid #f1f5f9',
                    }}>
                      <div style={{ fontFamily: 'monospace', fontSize: 13, fontWeight: 800, color: '#0f172a' }}>
                        {cp.checkpointCode}
                      </div>
                      {cp.category === 'Environmental' && (
                        <>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 3, flexWrap: 'wrap' }}>
                            <div style={{
                              fontSize: 10, fontWeight: 700, color: '#065f46',
                              background: '#d1fae5', padding: '1px 7px', borderRadius: 4,
                              display: 'inline-block', border: '1px solid #6ee7b7',
                            }}>
                              🌿 {cp.systemName ?? 'EM'}
                            </div>
                            <button
                              onClick={() => openTrace(cp)}
                              title="View full traceability — readings, EM sample lifecycle"
                              style={{
                                fontSize: 10, fontWeight: 700, color: '#6d28d9',
                                background: '#ede9fe', padding: '1px 7px', borderRadius: 4,
                                border: '1px solid #c4b5fd', cursor: 'pointer',
                              }}>
                              🔍 Trace
                            </button>
                          </div>
                          {cp.location && (
                            <div style={{ fontSize: 10, color: '#6b7280', marginTop: 2 }}>{cp.location}</div>
                          )}
                        </>
                      )}
                      {cp.checkpointType && cp.category !== 'Environmental' && (
                        <div style={{ fontSize: 10, color: '#9ca3af', marginTop: 2 }}>{cp.checkpointType}</div>
                      )}
                    </td>

                    {/* Slot cells */}
                    {allSlots.map(slot => {
                      const hasSlot = cpSlots.includes(slot)
                      if (!hasSlot) {
                        return (
                          <td key={slot} style={{ padding: '8px 6px', textAlign: 'center' }}>
                            <span style={{ color: '#e5e7eb', fontSize: 13, userSelect: 'none' }}>—</span>
                          </td>
                        )
                      }
                      const state = getCellState(slot, viewDate, cp.executedTodaySlots, todayStr, cp.executedSlotBreaches)
                      const cfg   = CELL_CFG[state]
                      const isDone = state === 'done' || state === 'done-alert' || state === 'done-action'
                      const qaStatus = cp.executedSlotQaStatus[slot]
                      const qaClickable = isReviewer && isDone && qaStatus !== 'Approved'
                      // For Environmental checkpoints, block execution until sample is ReceivedByLab or later
                      const EM_RECEIVED_STATUSES = ['ReceivedByLab', 'UnderAnalysis', 'ResultsApproved']
                      const emSampleForSlot = cp.category === 'Environmental'
                        ? emSamples.find(s => s.checkpointId === cp.checkpointId && s.slotLabel === slot)
                        : undefined
                      const emBlocked = cp.category === 'Environmental' && emSampleForSlot != null && !EM_RECEIVED_STATUSES.includes(emSampleForSlot.status)
                      const execClickable = cfg.clickable && !isDone && !emBlocked
                      const isClickable = qaClickable || execClickable
                      return (
                        <td key={slot} style={{ padding: '6px 4px', textAlign: 'center' }}>
                          <button
                            onClick={qaClickable ? () => openQaReview(cp, slot) : (execClickable ? () => openExecute(cp, slot) : undefined)}
                            disabled={!isClickable}
                            title={
                              emBlocked
                                ? `Sample not yet received by lab (${emSampleForSlot?.status}) — receive it first`
                                : qaClickable ? `QA Review ${cp.checkpointCode} @ ${slot}`
                                : execClickable ? `Record ${cp.checkpointCode} @ ${slot}`
                                : undefined
                            }
                            style={{
                              padding: '6px 8px', borderRadius: 8, minWidth: 78,
                              border: `1.5px solid ${emBlocked ? '#fcd34d' : cfg.border}`,
                              background: emBlocked ? '#fffbeb' : cfg.bg,
                              color: emBlocked ? '#92400e' : cfg.color,
                              fontSize: 11, fontWeight: 700,
                              cursor: isClickable ? 'pointer' : 'default',
                              opacity: state === 'upcoming' ? 0.55 : 1,
                              transition: 'opacity 0.1s',
                              fontFamily: 'inherit',
                            }}>
                            <div>{emBlocked ? '🔒 Pending' : cfg.label}</div>
                            {emBlocked && (
                              <div style={{ fontSize: 9, fontWeight: 700, marginTop: 2, color: '#b45309' }}>
                                {emSampleForSlot?.status === 'Collected' ? 'In Transit' : 'Not Collected'}
                              </div>
                            )}
                            {!emBlocked && isDone && qaStatus && (
                              <div style={{
                                fontSize: 9, fontWeight: 700, marginTop: 2,
                                color: qaStatus === 'Approved' ? '#065f46' : qaStatus === 'Rejected' ? '#991b1b' : '#6b7280',
                              }}>
                                {qaStatus === 'Approved' ? '✓ QA OK' : qaStatus === 'Rejected' ? '✗ Rejected' : '● QA Pending'}
                              </div>
                            )}
                          </button>
                        </td>
                      )
                    })}


                    {/* Progress + re-sample */}
                    <td style={{ padding: '10px 10px', textAlign: 'center' }}>
                      <span style={{
                        fontSize: 13, fontWeight: 800,
                        color: allDone ? '#15803d' : done > 0 ? '#0369a1' : '#9ca3af',
                      }}>
                        {done}/{total}
                        {allDone && <span style={{ marginLeft: 4, fontSize: 12 }}>✓</span>}
                      </span>
                      {total > 0 && (
                        <div style={{
                          height: 3, background: '#e5e7eb', borderRadius: 2, marginTop: 4, width: 48, margin: '4px auto 0',
                        }}>
                          <div style={{
                            height: 3, borderRadius: 2,
                            background: allDone ? '#16a34a' : '#3b82f6',
                            width: `${(done / total) * 100}%`,
                            transition: 'width 0.3s',
                          }} />
                        </div>
                      )}
                      {/* Re-sample button for EM ActionExceeded (Admin/QA only) */}
                      {cp.category === 'Environmental' && isReviewer &&
                        Object.values(cp.executedSlotBreaches).includes('action') && (
                        <button
                          onClick={() => handleResample(cp)}
                          disabled={resampleLoading === cp.checkpointCode}
                          title="Generate a new re-sample for this checkpoint"
                          style={{
                            marginTop: 6, padding: '3px 8px', borderRadius: 6,
                            border: '1px solid #fca5a5', background: '#fef2f2',
                            color: '#991b1b', fontSize: 10, fontWeight: 700,
                            cursor: resampleLoading === cp.checkpointCode ? 'not-allowed' : 'pointer',
                            display: 'block', width: '100%',
                          }}>
                          {resampleLoading === cp.checkpointCode ? '⏳' : '↺ Re-sample'}
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Legend */}
      <div style={{ display: 'flex', gap: 16, marginTop: 12, flexWrap: 'wrap' }}>
        {[
          { state: 'done' as CellState,         desc: 'Recorded — within limits' },
          { state: 'done-alert' as CellState,   desc: 'Recorded — alert limit breach' },
          { state: 'done-action' as CellState,  desc: 'Recorded — action limit breach' },
          { state: 'due' as CellState,          desc: 'Due now (±30 min)' },
          { state: 'overdue' as CellState,      desc: 'Overdue / missed' },
          { state: 'upcoming' as CellState,     desc: 'Scheduled (future)' },
        ].map(({ state, desc }) => {
          const cfg = CELL_CFG[state]
          return (
            <div key={state} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: '#6b7280' }}>
              <span style={{
                display: 'inline-block', width: 12, height: 12, borderRadius: 3,
                background: cfg.bg, border: `1.5px solid ${cfg.border}`,
              }} />
              {desc}
            </div>
          )
        })}
      </div>

      {/* ── QA slot-level review drawer ───────────────────────────────────── */}
      {reviewFor && (
        <Drawer
          title={`QA Review — ${reviewFor.cp.checkpointCode} @ ${reviewFor.slot}`}
          subtitle={`${viewDate} · Row #${reviewFor.rowId} · 21 CFR Part 11 e-signature required`}
          onClose={() => setReviewFor(null)}
          blocking width={480}
        >
          {/* Readings (read-only) */}
          {reviewReadings.length > 0 && (
            <div style={{ marginBottom: 16 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#374151', marginBottom: 8 }}>Recorded Readings</div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ background: '#f8fafc' }}>
                    <th style={{ padding: '6px 10px', textAlign: 'left', fontWeight: 600, color: '#6b7280', borderBottom: '1px solid #e5e7eb' }}>Parameter</th>
                    <th style={{ padding: '6px 10px', textAlign: 'right', fontWeight: 600, color: '#6b7280', borderBottom: '1px solid #e5e7eb' }}>Value</th>
                    <th style={{ padding: '6px 10px', textAlign: 'left', fontWeight: 600, color: '#6b7280', borderBottom: '1px solid #e5e7eb' }}>UoM</th>
                  </tr>
                </thead>
                <tbody>
                  {reviewReadings.map(r => (
                    <tr key={r.parameterId} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '6px 10px', color: '#374151' }}>
                        {r.parameterName}
                        <span style={{ marginLeft: 6, color: '#9ca3af', fontFamily: 'monospace', fontSize: 10 }}>{r.parameterCode}</span>
                      </td>
                      <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: 700, color: '#0f172a', fontFamily: 'monospace' }}>{r.value}</td>
                      <td style={{ padding: '6px 10px', color: '#6b7280' }}>{r.uom ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Breach warning */}
          {reviewFor.cp.executedSlotBreaches?.[reviewFor.slot] === 'action' && (
            <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: 8, padding: '10px 12px', marginBottom: 14, fontSize: 12, color: '#991b1b' }}>
              ⚠ Action limit breached — a deviation / CAPA must be opened before approving.
            </div>
          )}

          {/* Comments */}
          <div style={{ marginBottom: 14 }}>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#374151', marginBottom: 6 }}>
              Comments <span style={{ fontWeight: 400, color: '#9ca3af' }}>(optional)</span>
            </label>
            <textarea
              style={{ ...inp, width: '100%', boxSizing: 'border-box', minHeight: 60, resize: 'vertical' }}
              value={reviewForm.comments}
              onChange={e => setReviewForm(f => ({ ...f, comments: e.target.value }))}
              placeholder="QA review remarks…"
            />
          </div>

          {/* E-signature */}
          <Field label="Meaning">
            <input style={inp} value={reviewForm.meaning} onChange={e => setReviewForm(f => ({ ...f, meaning: e.target.value }))} />
          </Field>
          <Field label="Password (e-signature)">
            <input type="password" style={inp} value={reviewForm.password}
              onChange={e => setReviewForm(f => ({ ...f, password: e.target.value }))}
              placeholder="Your login password" autoFocus />
          </Field>

          {reviewError && <p style={{ fontSize: 12, color: '#dc2626', margin: '6px 0 0' }}>⚠ {reviewError}</p>}

          <div style={{ display: 'flex', gap: 10, marginTop: 24, paddingTop: 16, borderTop: '1px solid #e5e7eb', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => setReviewFor(null)}
              style={{ padding: '9px 20px', border: '1px solid #d1d5db', borderRadius: 8, background: '#fff', color: '#374151', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
              Cancel
            </button>
            {reviewFor.cp.executedSlotBreaches?.[reviewFor.slot] === 'action' && (
              <button
                type="button"
                onClick={() => { handleResample(reviewFor.cp); setReviewFor(null) }}
                disabled={resampleLoading === reviewFor.cp.checkpointCode}
                title="Generate a new re-sample for this checkpoint"
                style={{
                  padding: '9px 14px', borderRadius: 8, border: '1px solid #f97316',
                  background: '#fff7ed', color: '#c2410c', fontSize: 13, fontWeight: 700,
                  cursor: resampleLoading === reviewFor.cp.checkpointCode ? 'not-allowed' : 'pointer',
                }}>
                ↺ Re-sample
              </button>
            )}
            <button
              type="button"
              onClick={e => handleReview(e, 'Rejected')}
              disabled={reviewSaving || !reviewForm.password}
              style={{
                flex: 1, padding: '10px', borderRadius: 8, border: '1px solid #fca5a5',
                background: '#fef2f2', color: '#991b1b', fontSize: 13, fontWeight: 700,
                cursor: reviewSaving || !reviewForm.password ? 'not-allowed' : 'pointer',
                opacity: reviewSaving || !reviewForm.password ? 0.6 : 1,
              }}>
              ✗ Reject
            </button>
            <button
              type="button"
              onClick={e => handleReview(e, 'Approved')}
              disabled={reviewSaving || !reviewForm.password}
              style={{
                flex: 2, padding: '10px', borderRadius: 8, border: 'none',
                background: reviewSaving || !reviewForm.password ? '#9ca3af' : '#16a34a',
                color: '#fff', fontSize: 13, fontWeight: 700,
                cursor: reviewSaving || !reviewForm.password ? 'not-allowed' : 'pointer',
              }}>
              {reviewSaving ? 'Saving…' : '✓ Approve'}
            </button>
          </div>
        </Drawer>
      )}

      {/* ── Traceability Drawer ───────────────────────────────────────────── */}
      {traceFor && (
        <Drawer
          title={`🔍 Traceability — ${traceFor.checkpointCode}`}
          onClose={() => { setTraceFor(null); setTraceLog([]) }}
          blocking
          width={540}
        >
          {/* Checkpoint details */}
          <div style={{ background: '#f8fafc', borderRadius: 8, padding: '10px 14px', marginBottom: 14, fontSize: 12 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 16px' }}>
              {[
                ['System', traceFor.systemName ?? '—'],
                ['Location', traceFor.location ?? '—'],
                ['Category', traceFor.category],
                ['Date', viewDate],
              ].map(([k, v]) => (
                <div key={k}><span style={{ color: '#9ca3af', fontWeight: 600 }}>{k}: </span><span style={{ color: '#374151' }}>{v}</span></div>
              ))}
            </div>
          </div>

          {/* Process execution log (readings) */}
          <div style={{ fontWeight: 700, fontSize: 12, color: '#374151', marginBottom: 6 }}>📋 Execution Log — {viewDate}</div>
          {traceLoading ? (
            <div style={{ color: '#9ca3af', fontSize: 12, padding: '8px 0' }}>Loading…</div>
          ) : traceLog.length === 0 ? (
            <div style={{ color: '#9ca3af', fontSize: 12, padding: '8px 0' }}>No execution recorded for this date.</div>
          ) : (
            traceLog.map(entry => {
              const qaStatus = traceFor.executedSlotQaStatus[entry.slotLabel]
              return (
                <div key={entry.slotLabel} style={{ border: '1px solid #e5e7eb', borderRadius: 8, padding: '10px 12px', marginBottom: 8, background: '#fff' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                    <span style={{ fontWeight: 700, fontSize: 12, color: '#0f172a' }}>Slot {entry.slotLabel}</span>
                    <span style={{
                      fontSize: 11, fontWeight: 700, padding: '1px 8px', borderRadius: 20,
                      background: qaStatus === 'Approved' ? '#d1fae5' : qaStatus === 'Rejected' ? '#fef2f2' : '#fef9c3',
                      color: qaStatus === 'Approved' ? '#065f46' : qaStatus === 'Rejected' ? '#991b1b' : '#92400e',
                      border: `1px solid ${qaStatus === 'Approved' ? '#6ee7b7' : qaStatus === 'Rejected' ? '#fca5a5' : '#fde047'}`,
                    }}>
                      {qaStatus === 'Approved' ? '✓ QA Approved' : qaStatus === 'Rejected' ? '✗ QA Rejected' : '● QA Pending'}
                    </span>
                  </div>
                  {entry.readings?.length > 0 && (
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                      <thead>
                        <tr style={{ background: '#f8fafc' }}>
                          <th style={{ padding: '4px 8px', textAlign: 'left', color: '#6b7280', fontWeight: 600, borderBottom: '1px solid #e5e7eb' }}>Parameter</th>
                          <th style={{ padding: '4px 8px', textAlign: 'right', color: '#6b7280', fontWeight: 600, borderBottom: '1px solid #e5e7eb' }}>Value</th>
                          <th style={{ padding: '4px 8px', textAlign: 'left', color: '#6b7280', fontWeight: 600, borderBottom: '1px solid #e5e7eb' }}>UoM</th>
                        </tr>
                      </thead>
                      <tbody>
                        {entry.readings.map((r: { parameterId: number; parameterName: string; parameterCode: string; uom: string | null; value: string }) => {
                          const param = traceFor.parameters.find(p => p.parameterId === r.parameterId)
                          const tier = param ? checkLimits(r.value, param) : 'none'
                          return (
                            <tr key={r.parameterId} style={{ borderBottom: '1px solid #f1f5f9' }}>
                              <td style={{ padding: '4px 8px', color: '#374151' }}>{r.parameterName} <span style={{ color: '#9ca3af', fontFamily: 'monospace', fontSize: 10 }}>{r.parameterCode}</span></td>
                              <td style={{ padding: '4px 8px', textAlign: 'right', fontWeight: 700, fontFamily: 'monospace',
                                color: tier === 'action' ? '#dc2626' : tier === 'alert' ? '#d97706' : '#0f172a' }}>
                                {r.value}
                                {tier === 'action' && <span style={{ marginLeft: 4, fontSize: 10 }}>🔴</span>}
                                {tier === 'alert'  && <span style={{ marginLeft: 4, fontSize: 10 }}>⚠</span>}
                              </td>
                              <td style={{ padding: '4px 8px', color: '#6b7280' }}>{r.uom ?? '—'}</td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              )
            })
          )}

          {/* EM Sample lifecycle for this checkpoint */}
          {(() => {
            const cpSamples = emSamples.filter(s => s.checkpointId === traceFor.checkpointId)
            if (cpSamples.length === 0) return null
            const EM_STEPS = ['Generated', 'Collected', 'Received by Lab', 'Analyzed']
            const EM_STEP_IDX: Record<string, number> = { Scheduled: 0, Generated: 0, Collected: 1, ReceivedByLab: 2, UnderAnalysis: 3, ResultsApproved: 3 }
            return (
              <div style={{ marginTop: 16 }}>
                <div style={{ fontWeight: 700, fontSize: 12, color: '#374151', marginBottom: 8 }}>🧪 EM Sample Lifecycle</div>
                {cpSamples.map(s => {
                  const curStep = EM_STEP_IDX[s.status] ?? 0
                  return (
                    <div key={s.emSampleId} style={{ border: '1px solid #e5e7eb', borderRadius: 8, padding: '10px 12px', marginBottom: 8, background: '#fff' }}>
                      <div style={{ fontFamily: 'monospace', fontSize: 12, fontWeight: 800, color: '#0f172a', marginBottom: 8 }}>{s.sampleNumber}</div>
                      <div style={{ display: 'flex', alignItems: 'flex-start' }}>
                        {EM_STEPS.map((step, i) => (
                          <div key={step} style={{ display: 'flex', alignItems: 'center', flex: 1 }}>
                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 1 }}>
                              <div style={{
                                width: 24, height: 24, borderRadius: '50%',
                                background: i <= curStep ? '#16a34a' : '#f3f4f6',
                                border: `2px solid ${i <= curStep ? '#16a34a' : '#d1d5db'}`,
                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                fontSize: 10, color: i <= curStep ? '#fff' : '#9ca3af', fontWeight: 800,
                              }}>
                                {i <= curStep ? '✓' : i + 1}
                              </div>
                              <div style={{ fontSize: 9, color: i <= curStep ? '#16a34a' : '#9ca3af', marginTop: 3, textAlign: 'center', lineHeight: 1.2 }}>{step}</div>
                            </div>
                            {i < EM_STEPS.length - 1 && (
                              <div style={{ height: 2, flex: 0.5, background: i < curStep ? '#16a34a' : '#e5e7eb', marginBottom: 14, minWidth: 8 }} />
                            )}
                          </div>
                        ))}
                      </div>
                      {s.collectedAt && <div style={{ fontSize: 11, color: '#6b7280', marginTop: 4 }}>Collected: {new Date(s.collectedAt).toLocaleString('en-GB')}{s.collectedBy ? ` by ${s.collectedBy}` : ''}</div>}
                      {s.resultStatus && (
                        <div style={{ fontSize: 11, fontWeight: 700, marginTop: 3, color: s.resultStatus === 'ActionExceeded' ? '#dc2626' : s.resultStatus === 'AlertExceeded' ? '#d97706' : '#065f46' }}>
                          Result: {s.resultStatus}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )
          })()}
        </Drawer>
      )}

      {/* ── 3-Month Schedule Drawer ───────────────────────────────────────── */}
      {showSchedule && (
        <Drawer
          title="📅 Upcoming Checkpoint Schedule"
          onClose={() => setShowSchedule(false)}
          width={560}
        >
          {/* Range selector */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
            {([30, 60, 90] as const).map(d => (
              <button key={d} onClick={() => setScheduleRange(d)} style={{
                padding: '5px 14px', borderRadius: 7, fontWeight: 700, fontSize: 12, cursor: 'pointer',
                border: `1.5px solid ${scheduleRange === d ? '#7c3aed' : '#d1d5db'}`,
                background: scheduleRange === d ? '#f5f3ff' : '#fff',
                color: scheduleRange === d ? '#5b21b6' : '#374151',
              }}>
                {d} days
              </button>
            ))}
          </div>

          {/* Schedule list */}
          {(() => {
            const today = new Date()
            const upcoming: { date: string; cps: Checkpoint[] }[] = []
            for (let i = 0; i < scheduleRange; i++) {
              const d = new Date(today)
              d.setDate(today.getDate() + i)
              const dateStr = d.toISOString().split('T')[0]
              const dow = d.getDay() // 0=Sun,1=Mon…6=Sat
              const dayOfMonth = d.getDate()

              const due = checkpoints.filter(cp => {
                if (!cp.isActive) return false
                if (cp.triggerMode === 'Daily') return true
                if (cp.triggerMode === 'Weekly') {
                  // timeSlots might store the day-of-week pattern; fall back to Mon (1)
                  const slot = cp.timeSlots ?? ''
                  const dayMatch = slot.match(/day[_\-]?(\d)/i)
                  const targetDow = dayMatch ? parseInt(dayMatch[1]) : 1
                  return dow === targetDow
                }
                if (cp.triggerMode === 'Monthly') {
                  return dayOfMonth === 1
                }
                if (cp.triggerMode === 'Shift' && cp.shiftIntervalHrs) {
                  // Show every day for shift-based
                  return true
                }
                // TimeSlot / other — show every day
                return true
              })
              if (due.length > 0) upcoming.push({ date: dateStr, cps: due })
            }

            if (upcoming.length === 0) return (
              <div style={{ color: '#9ca3af', fontSize: 13 }}>No scheduled checkpoints found for the next {scheduleRange} days.</div>
            )

            // Group by week
            let lastWeek = ''
            return upcoming.map(({ date, cps: due }) => {
              const d = new Date(date)
              const weekStart = new Date(d)
              weekStart.setDate(d.getDate() - d.getDay())
              const weekLabel = `Week of ${weekStart.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`
              const showWeek = weekLabel !== lastWeek
              lastWeek = weekLabel
              const isToday = date === todayStr
              const isPast = date < todayStr
              return (
                <div key={date}>
                  {showWeek && (
                    <div style={{ fontSize: 10, fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: 1, margin: '12px 0 6px' }}>
                      {weekLabel}
                    </div>
                  )}
                  <div style={{
                    border: `1px solid ${isToday ? '#c4b5fd' : '#e5e7eb'}`,
                    background: isToday ? '#faf5ff' : isPast ? '#f9fafb' : '#fff',
                    borderRadius: 8, padding: '8px 12px', marginBottom: 6,
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ fontWeight: 800, fontSize: 12, color: isToday ? '#5b21b6' : isPast ? '#9ca3af' : '#0f172a' }}>
                        {d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}
                        {isToday && <span style={{ marginLeft: 6, background: '#7c3aed', color: '#fff', fontSize: 9, fontWeight: 700, padding: '1px 6px', borderRadius: 10 }}>TODAY</span>}
                      </span>
                      <span style={{ fontSize: 11, color: '#6b7280' }}>{due.length} checkpoint{due.length !== 1 ? 's' : ''}</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      {due.map(cp => (
                        <div key={cp.checkpointId} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
                          <span style={{ fontFamily: 'monospace', fontWeight: 700, color: '#374151' }}>{cp.checkpointCode}</span>
                          {cp.systemName && <span style={{ color: '#065f46', background: '#d1fae5', padding: '0 5px', borderRadius: 3, fontSize: 10, fontWeight: 700 }}>{cp.systemName}</span>}
                          {cp.location && <span style={{ color: '#6b7280' }}>{cp.location}</span>}
                          <span style={{ marginLeft: 'auto', color: '#9ca3af', fontSize: 10 }}>{cp.triggerMode}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )
            })
          })()}
        </Drawer>
      )}

      {/* ── Barcode Label Print Modal ─────────────────────────────────────── */}
      {showBarcodeModal && generatedSamples.length > 0 && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 1000,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          <div style={{ background: '#fff', borderRadius: 16, padding: 24, maxWidth: 720, width: '95vw', maxHeight: '90vh', overflowY: 'auto', boxShadow: '0 20px 60px rgba(0,0,0,0.3)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#0f172a' }}>EM Sample Labels</h3>
                <p style={{ margin: '3px 0 0', fontSize: 12, color: '#6b7280' }}>
                  {generatedSamples.length} label{generatedSamples.length !== 1 ? 's' : ''} — print and attach to sample containers
                </p>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  onClick={handlePrintBarcodes}
                  style={{ padding: '8px 18px', borderRadius: 8, border: 'none', background: '#0f172a', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>
                  🖨 Print Labels
                </button>
                <button
                  onClick={() => setShowBarcodeModal(false)}
                  style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #e5e7eb', background: '#fff', color: '#374151', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                  Close
                </button>
              </div>
            </div>
            <div ref={printRef} style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              {generatedSamples.map(s => (
                <div key={s.emSampleId} className="label" style={{
                  border: '1.5px solid #d1d5db', borderRadius: 10, padding: '10px 14px',
                  textAlign: 'center', minWidth: 200, background: '#fafafa',
                }}>
                  <div className="label-code" style={{ fontSize: 11, fontWeight: 800, color: '#0f172a', marginBottom: 4, fontFamily: 'monospace' }}>
                    {s.sampleNumber}
                  </div>
                  <Barcode
                    value={s.sampleNumber}
                    width={1.4}
                    height={40}
                    fontSize={9}
                    margin={2}
                    displayValue={false}
                  />
                  <div className="label-loc" style={{ fontSize: 10, color: '#374151', marginTop: 4 }}>
                    {s.systemName ?? s.checkpointCode}
                    {s.location ? ` · ${s.location}` : ''}
                  </div>
                  <div style={{ fontSize: 10, color: '#6b7280', marginTop: 2 }}>
                    {s.slotLabel} · {s.samplingDate}
                  </div>
                  <div className="label-exp" style={{ fontSize: 9, color: '#dc2626', marginTop: 3 }}>
                    Expires: {new Date(s.expiresAt).toLocaleDateString('en-GB')}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ── EM Samples Panel ──────────────────────────────────────────────── */}
      {showEmPanel && (
        <Drawer
          title={`EM Samples — ${viewDate}`}
          subtitle="Status transitions: Scheduled → Collected → ReceivedByLab → ResultsApproved"
          onClose={() => setShowEmPanel(false)}
          width={560}
        >
          {emSamplesLoading ? (
            <div style={{ textAlign: 'center', padding: '40px 0', color: '#9ca3af' }}>Loading…</div>
          ) : emSamples.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '40px 0', color: '#9ca3af' }}>
              <div style={{ fontSize: 32, marginBottom: 8 }}>🧪</div>
              <p style={{ margin: 0, fontSize: 13 }}>No EM samples found for {viewDate}.</p>
              <p style={{ margin: '6px 0 0', fontSize: 12, color: '#9ca3af' }}>Click "Generate Samples" to create them.</p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {/* Summary by status */}
              {(() => {
                const counts: Record<string, number> = {}
                emSamples.forEach(s => { counts[s.status] = (counts[s.status] ?? 0) + 1 })
                const STATUS_COLOR: Record<string, { bg: string; color: string; border: string }> = {
                  Scheduled:       { bg: '#eff6ff', color: '#1d4ed8', border: '#93c5fd' },
                  Collected:       { bg: '#fef9c3', color: '#854d0e', border: '#fde047' },
                  ReceivedByLab:   { bg: '#fef3c7', color: '#b45309', border: '#fcd34d' },
                  UnderAnalysis:   { bg: '#ede9fe', color: '#6d28d9', border: '#c4b5fd' },
                  ResultsApproved: { bg: '#d1fae5', color: '#065f46', border: '#6ee7b7' },
                  Invalid:         { bg: '#f3f4f6', color: '#6b7280', border: '#d1d5db' },
                }
                return (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                    {Object.entries(counts).map(([st, cnt]) => {
                      const c = STATUS_COLOR[st] ?? { bg: '#f3f4f6', color: '#6b7280', border: '#d1d5db' }
                      return (
                        <span key={st} style={{ padding: '3px 10px', borderRadius: 20, border: `1px solid ${c.border}`, background: c.bg, color: c.color, fontSize: 11, fontWeight: 700 }}>
                          {st} ({cnt})
                        </span>
                      )
                    })}
                  </div>
                )
              })()}

              {emSamples.map(s => {
                const isExpired = new Date(s.expiresAt) < new Date() && s.status === 'Scheduled'
                const canTransition = s.status === 'Scheduled' || s.status === 'Collected'
                const nextLabel = s.status === 'Scheduled' ? '→ Mark Collected' : s.status === 'Collected' ? '→ Received by Lab' : null
                const EM_STEPS = ['Generated', 'Collected', 'Received by Lab', 'Analyzed']
                const EM_STEP_IDX: Record<string, number> = { Scheduled: 0, Generated: 0, Collected: 1, ReceivedByLab: 2, UnderAnalysis: 3, ResultsApproved: 3 }
                const curStep = EM_STEP_IDX[s.status] ?? 0
                return (
                  <div key={s.emSampleId} style={{
                    border: `1.5px solid ${isExpired ? '#fca5a5' : s.status === 'ResultsApproved' ? '#6ee7b7' : '#e5e7eb'}`,
                    background: isExpired ? '#fef2f2' : s.status === 'ResultsApproved' ? '#f0fdf4' : '#fff',
                    borderRadius: 10, padding: '12px 14px',
                  }}>
                    {/* EM Lifecycle Stepper */}
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 0, marginBottom: 10 }}>
                      {EM_STEPS.map((step, i) => (
                        <div key={step} style={{ display: 'flex', alignItems: 'center', flex: 1 }}>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 1 }}>
                            <div style={{
                              width: 22, height: 22, borderRadius: '50%',
                              background: i <= curStep ? '#16a34a' : '#f3f4f6',
                              border: `2px solid ${i <= curStep ? '#16a34a' : '#d1d5db'}`,
                              display: 'flex', alignItems: 'center', justifyContent: 'center',
                              fontSize: 10, color: i <= curStep ? '#fff' : '#9ca3af', fontWeight: 800,
                            }}>
                              {i <= curStep ? '✓' : i + 1}
                            </div>
                            <div style={{ fontSize: 9, color: i <= curStep ? '#16a34a' : '#9ca3af', marginTop: 3, textAlign: 'center', lineHeight: 1.2 }}>
                              {step}
                            </div>
                          </div>
                          {i < EM_STEPS.length - 1 && (
                            <div style={{ height: 2, flex: 0.4, background: i < curStep ? '#16a34a' : '#e5e7eb', marginBottom: 14, minWidth: 8 }} />
                          )}
                        </div>
                      ))}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ flex: 1 }}>
                        <div style={{ fontFamily: 'monospace', fontSize: 13, fontWeight: 800, color: '#0f172a' }}>
                          {s.sampleNumber}
                        </div>
                        <div style={{ fontSize: 11, color: '#6b7280', marginTop: 2 }}>
                          {s.systemName ?? s.checkpointCode} {s.location ? `· ${s.location}` : ''} · Slot {s.slotLabel}
                        </div>
                        {isExpired && (
                          <div style={{ fontSize: 11, color: '#dc2626', fontWeight: 700, marginTop: 3 }}>
                            ⚠ Expired {new Date(s.expiresAt).toLocaleDateString('en-GB')} — collection overdue
                          </div>
                        )}
                        {s.resultStatus && (
                          <div style={{ fontSize: 11, fontWeight: 700, marginTop: 3,
                            color: s.resultStatus === 'ActionExceeded' ? '#991b1b' : s.resultStatus === 'AlertExceeded' ? '#b45309' : '#065f46',
                          }}>
                            Result: {s.resultStatus}
                            {s.investigationStatus && ` · Investigation: ${s.investigationStatus}`}
                          </div>
                        )}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
                        <span style={{
                          padding: '2px 10px', borderRadius: 20, fontSize: 11, fontWeight: 700,
                          background: s.status === 'ResultsApproved' ? '#d1fae5' : s.status === 'Scheduled' ? '#eff6ff' : '#fef9c3',
                          color: s.status === 'ResultsApproved' ? '#065f46' : s.status === 'Scheduled' ? '#1d4ed8' : '#854d0e',
                          border: `1px solid ${s.status === 'ResultsApproved' ? '#6ee7b7' : s.status === 'Scheduled' ? '#93c5fd' : '#fde047'}`,
                        }}>
                          {s.status}
                        </span>
                        {canTransition && nextLabel && (
                          <button
                            onClick={() => handleEmStatusTransition(s)}
                            disabled={emStatusSaving === s.emSampleId}
                            style={{
                              padding: '5px 12px', borderRadius: 7, border: 'none',
                              background: '#0f172a', color: '#fff', fontSize: 11, fontWeight: 700,
                              cursor: emStatusSaving === s.emSampleId ? 'not-allowed' : 'pointer',
                              opacity: emStatusSaving === s.emSampleId ? 0.6 : 1,
                              whiteSpace: 'nowrap',
                            }}>
                            {emStatusSaving === s.emSampleId ? '…' : nextLabel}
                          </button>
                        )}
                        {/* Print barcode label — available once sample is received by lab */}
                        {['ReceivedByLab', 'UnderAnalysis', 'ResultsApproved'].includes(s.status) && (
                          <button
                            onClick={() => { setGeneratedSamples([s]); setShowBarcodeModal(true) }}
                            title="Print barcode label for this sample"
                            style={{
                              padding: '5px 10px', borderRadius: 7, border: '1px solid #c4b5fd',
                              background: '#ede9fe', color: '#6d28d9', fontSize: 11, fontWeight: 700,
                              cursor: 'pointer', whiteSpace: 'nowrap',
                            }}>
                            🏷 Label
                          </button>
                        )}
                      </div>
                    </div>
                    {s.collectedBy && (
                      <div style={{ fontSize: 10, color: '#9ca3af', marginTop: 6 }}>
                        Collected by {s.collectedBy}
                        {s.receivedAt && ` · Received ${new Date(s.receivedAt).toLocaleDateString('en-GB')}`}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </Drawer>
      )}

      {/* ── Execute drawer ────────────────────────────────────────────────── */}
      {execFor && (
        <Drawer
          title={`Record — ${execFor.checkpoint.checkpointCode} @ ${execFor.slotLabel}`}
          subtitle="21 CFR Part 11 — immutable audit entry"
          onClose={() => setExecFor(null)}
          blocking width={480}
        >
          <p style={{ margin: '0 0 16px', fontSize: 13, color: '#6b7280' }}>
            Record your readings and confirm with e-signature.
          </p>
          <form onSubmit={handleExecute}>

            {/* Link to sample */}
            <div style={{ marginBottom: 16 }}>
              <label style={{ fontSize: 13, fontWeight: 600, color: '#374151', display: 'block', marginBottom: 6 }}>
                Link to Sample <span style={{ fontSize: 11, color: '#9ca3af', fontWeight: 400 }}>(optional)</span>
              </label>
              <select
                style={{ ...inp, margin: 0 }}
                value={execSampleId ?? ''}
                onChange={e => setExecSampleId(e.target.value ? Number(e.target.value) : null)}
              >
                <option value="">— No sample link —</option>
                {execSamples.map(s => (
                  <option key={s.sampleId} value={s.sampleId}>
                    {s.sampleNumber} · {s.materialName}{s.lotNumber ? ` / ${s.lotNumber}` : ''}
                  </option>
                ))}
              </select>
              {execSamples.length === 0 && (
                <p style={{ margin: '4px 0 0', fontSize: 11, color: '#9ca3af' }}>
                  No samples linked to this checkpoint.
                </p>
              )}
            </div>
            <div style={{ height: 1, background: '#e5e7eb', marginBottom: 16 }} />

            {/* Parameter readings */}
            {execFor.checkpoint.parameters.length > 0 && (
              <div style={{ marginBottom: 18 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#374151', marginBottom: 10 }}>
                  Parameter Readings
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {execFor.checkpoint.parameters.map(p => {
                    const rawVal = execReadings[p.parameterId] ?? ''
                    const tier   = rawVal !== '' ? checkLimits(rawVal, p) : 'none'
                    const ts     = TIER_STYLE[tier]
                    const hasLimits = p.alertMin != null || p.alertMax != null || p.actionMin != null || p.actionMax != null
                    return (
                      <div key={p.parameterId} style={{
                        border: `1.5px solid ${ts.border}`,
                        background: ts.background,
                        borderRadius: 8,
                        padding: '10px 12px',
                        transition: 'border-color 0.15s, background 0.15s',
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                          <label style={{ fontSize: 13, color: '#374151', fontWeight: 600 }}>
                            {p.parameterName}
                            <span style={{ marginLeft: 6, fontSize: 11, color: '#9ca3af', fontFamily: 'monospace', fontWeight: 400 }}>{p.parameterCode}</span>
                          </label>
                          {ts.badge && rawVal !== '' && (
                            <span style={{
                              fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 6,
                              background: tier === 'action' ? '#fef2f2' : tier === 'alert' ? '#fffbeb' : '#f0fdf4',
                              color:      tier === 'action' ? '#dc2626' : tier === 'alert' ? '#b45309' : '#15803d',
                              border:     `1px solid ${tier === 'action' ? '#fca5a5' : tier === 'alert' ? '#fcd34d' : '#86efac'}`,
                            }}>{ts.badge}</span>
                          )}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {p.dataType === 'PassFail' ? (
                            <select
                              style={{ ...inp, margin: 0, flex: 1 }}
                              value={rawVal}
                              onChange={e => setExecReadings(r => ({ ...r, [p.parameterId]: e.target.value }))}>
                              <option value="">— Select —</option>
                              <option value="Pass">Pass</option>
                              <option value="Fail">Fail</option>
                            </select>
                          ) : (
                            <input
                              type="number" step="any"
                              style={{ ...inp, margin: 0, flex: 1, borderColor: ts.border }}
                              value={rawVal}
                              onChange={e => setExecReadings(r => ({ ...r, [p.parameterId]: e.target.value }))}
                              placeholder="Enter value"
                            />
                          )}
                          {p.uom && <span style={{ fontSize: 12, color: '#6b7280', whiteSpace: 'nowrap', minWidth: 30 }}>{p.uom}</span>}
                        </div>
                        {hasLimits && (
                          <div style={{ marginTop: 5, fontSize: 11, color: '#9ca3af', display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                            {(p.alertMin != null || p.alertMax != null) && (
                              <span style={{ color: '#b45309' }}>
                                ⚠ Alert: {p.alertMin != null ? `≥${p.alertMin}` : ''}{p.alertMin != null && p.alertMax != null ? ' – ' : ''}{p.alertMax != null ? `≤${p.alertMax}` : ''}
                              </span>
                            )}
                            {(p.actionMin != null || p.actionMax != null) && (
                              <span style={{ color: '#dc2626' }}>
                                🔴 Action: {p.actionMin != null ? `≥${p.actionMin}` : ''}{p.actionMin != null && p.actionMax != null ? ' – ' : ''}{p.actionMax != null ? `≤${p.actionMax}` : ''}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
                <div style={{ height: 1, background: '#e5e7eb', margin: '14px 0' }} />
              </div>
            )}

            <Field label="Password (re-enter to confirm identity)">
              <input style={inp} type="password" value={execForm.password}
                onChange={e => setExecForm(f => ({ ...f, password: e.target.value }))} required autoFocus />
            </Field>
            <Field label="Meaning of Signature">
              <input style={inp} value={execForm.meaning}
                onChange={e => setExecForm(f => ({ ...f, meaning: e.target.value }))} required />
            </Field>
            <Field label="Reason / Observation">
              <input style={inp} value={execForm.reason}
                onChange={e => setExecForm(f => ({ ...f, reason: e.target.value }))} required
                placeholder="e.g. All readings within acceptable range" />
            </Field>
            {execError && <p style={{ color: '#dc2626', fontSize: 13, marginBottom: 8 }}>⚠ {execError}</p>}
            <DrawerFooter saving={execSaving} onCancel={() => setExecFor(null)} label="Submit & Sign" />
          </form>
        </Drawer>
      )}
    </div>
  )
}
