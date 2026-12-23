'use client'

import { useEffect, useState, useCallback, useRef, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useAuth } from '@/lib/auth'
import { AppStore, isDbId, type SyncState, type UpdateOptions, type UpdateResult } from '@/lib/stores/AppStore'
import { EventStore } from '@/lib/stores/EventStore'
import { STAGES } from '@/lib/constants'
import type { Application, DueCheck, HiringEvent } from '@/lib/types'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { listingHref } from '@/lib/listingHref.js'
import OutcomeCard from '@/components/OutcomeCard'
import { firstPartyReportCount } from '@/lib/server/reportCounts'
import { isGradeableScore } from '@/lib/gradeGate'
import { gradeLetter } from '@/lib/companyDisplay'
import WithdrawModal from '@/components/WithdrawModal'
import PageHeader from '@/components/shell/PageHeader'
import GuestTracker, { GuestTrackerShell } from '@/components/tracker/GuestTracker'
import EventPlan from '@/components/tracker/EventPlan'
import { EVENT_ANSWERS, eventAnsweredEvent, eventStage } from '@/lib/tracker/eventPlan.js'
import InboxAutopilot from '@/components/tracker/InboxAutopilot'
import InterviewPrep from '@/components/tracker/InterviewPrep'
import ApplicationForm from '@/components/tracker/ApplicationForm'
import ConfirmDialog from '@/components/tracker/ConfirmDialog'
import StagePipeline from '@/components/tracker/StagePipeline'
import { emptyForm, formFromApplication, toNewApplication, editChanges, type ApplicationForm as FormValues } from '@/lib/stores/applicationEdit'
import { nextCheckLine, daysSince } from '@/lib/stores/checkSchedule'
import { splitOpenDuplicates } from '@/lib/stores/applicationDupes'
import { sortApplications, filterApplications, SORT_MODES, PAGE_SIZE, type SortMode } from '@/lib/stores/applicationOrder'
import { checkAnsweredEvent, checkSnoozedEvent, checkLabel, impliedChecks, isSuperseded } from '@/lib/stores/checkEvents'
import { responded } from '@/lib/stores/outcomes'
import { companySlug } from '@/lib/cardCopy.js'
import { cleanCompany } from '@/lib/signupIntent.js'
import { slugSegment, loginHref } from '@/lib/safeHref.js'
import { replaceParam, useScrollMemory } from '@/lib/nav/urlState'
import { showToast } from '@/lib/toast'
import { _sync } from '@/lib/sync'
import { aiHeaders } from '@/lib/aiHeaders'
import { showReportReward } from '@/lib/rewardNotice'
import s from '@/components/tracker/tracker.module.css'
import Icon, { type IconName } from '@/components/ui/Icon'
import LayoffNote from '@/components/layoffs/LayoffNote'
import { LoadError, PageSkeleton } from '@/components/shell/LoadStates'
import type { CheckType } from '@/lib/constants'
const SurveyModal = dynamic(() => import('@/components/SurveyModal'), { ssr: false })
const ResumeSurveyModal = dynamic(() => import('@/components/ResumeSurveyModal'), { ssr: false })

const STATUS_MAP: Record<string, string> = {
  active: '',
  ghosted: 'ghosted',
  hired: 'hired',
  rejected: 'rejected',
  withdrawn: 'rejected',
}

// "Day N" = California calendar days since applying (lib/stores/checkSchedule daysSince — the same
// count the day-7/14/30 check-ins fire on). Never a 24-hour-period count or a UTC day.
const getDaysSince = (ts: number): number => daysSince(ts)

type Watch = { tone: 'ok' | 'warn' | 'danger'; text: string }
type Intel = { ghost_rate?: number; avg_wait_days?: number; report_count?: number; first_party_report_count?: number; data_source?: string | null; overall_score?: number }
// batch_scores payload (api/reports.js): report_count is FUSED; first_party_report_count is the honest count.
type ScoreIntel = { ghost_rate: number; overall_score: number; report_count: number; avg_wait_days?: number; first_party_report_count?: number; data_source?: string | null }
// Time-aware "is this normal?" verdict — the insight only Seen can give: compare how
// long an application has been silent against how this company ACTUALLY responds.
// Stated as fact ("they ghost 42%") ONLY when first-party applicant accounts back it; a score
// built from web research alone (fused report_count > 0, first-party 0) is worded as an estimate.
function ghostWatch(days: number, intel?: Intel): Watch | null {
  if (!intel || !intel.report_count || !intel.avg_wait_days) return null
  const w = Math.round(intel.avg_wait_days)
  if (w <= 0) return null
  const gp = Math.round((intel.ghost_rate || 0) * 100)
  const est = firstPartyReportCount(intel) === 0
  const avg = est ? `~${w}d estimated average` : `~${w}d average`
  if (days <= w) return { tone: 'ok', text: `Day ${days} · typical first response here is ${est ? `estimated at ~${w}d` : `~${w}d`} — still in the normal window.` }
  if (days <= w * 2) return { tone: 'warn', text: `Day ${days} · past their ${avg} — a good time to follow up${gp >= 30 ? (est ? `; estimated ghost rate ${gp}%` : `; they ghost ${gp}%`) : ''}.` }
  const x = (days / w).toFixed(1)
  return { tone: 'danger', text: `Day ${days} · ${x}× their ${avg}${gp >= 30 ? (est ? ` — estimated ghost rate ${gp}%. Likely ghosted.` : ` — they ghost ${gp}% of applicants here. Likely ghosted.`) : ' — likely ghosted.'}` }
}

// An offer or rejection recorded under 2 days after applying (anti-gaming flag set by AppStore and
// the server): asked once, gently, on the card (audit 3 L5).
const fastOutcome = (app: Application) => (app.events || []).some(e => !isSuperseded(e) && (e.anomaly_flags || []).includes('impossible_timeline'))

const STAGE_RANK = (st: string) => STAGES.indexOf(st as typeof STAGES[number])
/** A check-in answer only ever RAISES the stage (a "Got a response" never moves a Final Round card back). */
const raise = (app: Application, stage: string): Partial<Application> => (STAGE_RANK(stage) > STAGE_RANK(app.stage) ? { stage } : {})

// Interview Prep shows from the moment a card reaches an interview stage (lib/server/interviewPrep.js).
const PREP_STAGES = ['Phone Screen', 'Interview', 'Final Round']
/** The interview date the person entered on the card (an interview_scheduled event), or ''. */
function interviewAt(app: Application): string {
  const ev = [...(app.events || [])].reverse().find(e => e.type === 'interview_scheduled' && typeof e.data?.at === 'string')
  return ev ? String(ev.data!.at) : ''
}

function AppCard({ app, expanded, setExpanded, onUpdate, onEdit, onRemove, onShare, onReload, intel, check, onAnswer, onSnooze, sync, onRetry, isPro, autoPrep, leadPrep, onSchedule, onEventAnswer }: {
  /** Answers "How did the hiring event go?" on a card added with "I'm going" (components/tracker/EventPlan.tsx). */
  onEventAnswer: (appId: string, answer: string) => void
  /** This card reached an interview a moment ago: its Interview Prep opens first and comes into view. */
  leadPrep: boolean
  /** Saves the interview date the person picked on the prep panel. */
  onSchedule: (id: string, iso: string) => void
  app: Application
  /** The account has Pro access (subscription, comp, or an Interview Prep window). */
  isPro: boolean
  /** Just back from buying Interview Prep for this card — build the pack straight away. */
  autoPrep: boolean
  /** One card open at a time (the page owns it, so the phone's floating button can get out of its way). */
  expanded: boolean
  setExpanded: (open: boolean) => void
  onUpdate: (id: string, changes: Partial<Application>) => void
  /** Opens the Edit form (company, role, location, platform, applied-on). */
  onEdit: (app: Application) => void
  /** Delete after its own confirm: AppStore.remove — nothing is reported anywhere. */
  onRemove: (id: string) => Promise<void>
  onShare: (app: Application) => void
  onReload: () => void
  intel?: Intel
  /** The one check-in due on this application, asked right on its card. */
  check?: DueCheck
  onAnswer: (appId: string, checkType: CheckType, data: Record<string, unknown>) => void
  onSnooze: (appId: string, checkType: CheckType) => void
  /** Where this card stands with the account (H5): saving now, synced, or kept on this device only. */
  sync: SyncState
  onRetry: (id: string) => void
}) {
  const [withdrawing, setWithdrawing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const days = getDaysSince(app.appliedAt)
  const statusClass = STATUS_MAP[app.status] || ''
  const isActive = app.status === 'active'
  const ghostRate = intel?.ghost_rate
  // "still in the normal window" is about waiting to hear back; a card at an interview stage has heard (round 3)
  const watch = isActive && !PREP_STAGES.includes(app.stage) ? ghostWatch(days, intel) : null
  const listing = listingHref(app)
  // 40px hit area without growing the row (negative vertical margin).
  const linkStyle = { fontFamily: 'var(--mono)', fontSize: 'var(--fs-meta)', color: 'var(--blue)', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', minHeight: 40, padding: '0 .5rem', margin: '-8px -.5rem' } as const
  // "Next check-in Oct 30 — did they respond?" — while a check is due the card asks it instead; a check
  // put off with "Later" says when it comes back ("We'll ask again Oct 25 — …", audit 3 M6).
  const next = isActive && !check ? EventStore.nextCheck(app) : null
  const snoozedUntil = next?.due ? EventStore.snoozedUntil(app, next.type) : null
  const nextLine = isActive && !check ? nextCheckLine(app.appliedAt, [...EventStore.answeredChecks(app), ...impliedChecks(app.stage)], Date.now(), snoozedUntil) : null
  // The company page, by the ONE slug scheme (lib/cardCopy companySlug), re-encoded through safeHref.
  const coHref = app.company ? `/company/${slugSegment(companySlug(app.company))}` : null
  const fmt = (ms: number) => new Date(ms).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric' })

  return (
    <div className={`app-card ${statusClass}`} id={`app_${app.id}`}>
      {/* Clickable header — tap to expand/collapse update actions */}
      <div
        className="app-card-head"
        onClick={() => { if (isActive) setExpanded(!expanded) }}
        style={{ cursor: isActive ? 'pointer' : 'default', marginBottom: isActive ? '.35rem' : undefined }}
      >
        <div className="app-card-logo">{app.company.charAt(0)}</div>
        <div style={{ flex: 1, minWidth: 0 }}>
          {coHref
            ? <Link href={coHref} className={`app-card-co ${s.coLine}`} onClick={e => e.stopPropagation()} title={`${app.company} on Seen`}>{app.company}</Link>
            : <div className={`app-card-co ${s.coLine}`}>{app.company}</div>}
          <div className={`app-card-title ${s.roleLine}`}>{app.role}</div>
          {app.location && <div className={s.locLine}>{app.location}</div>}
          {/* Set by the employer from their Seen applications inbox (lib/server/seenApply.js) — only an
              Apply-on-Seen application has an employer on Seen. Prod's column default ("New") used to put
              "EMPLOYER: NEW" on every hand-tracked card. */}
          {app.seenApply && app.employerStage && (
            <div className={`${s.empBadge}${app.employerStage === 'Not selected' ? ' ' + s.neg : ''}`} title={`${app.company} set this from their Seen applications inbox — it is their status for your application, not Seen's guess.`}>
              <Icon name="briefcase-business" size={13} /> Employer: {app.employerStage}
            </div>
          )}
          {/* Inbox Autopilot read an employer email about this application (lib/server/inbox/apply.js). */}
          {(() => {
            const fromEmail = (app.events || []).filter(e => e.source === 'email')
            if (!fromEmail.length) return null
            const last = fromEmail[fromEmail.length - 1]
            const label: Record<string, string> = { application_submitted: 'confirmation', interview_received: 'interview invite', assessment_received: 'assessment', rejected: 'rejection', offer_received: 'offer' }
            return (
              <div title="Updated from an email you forwarded to Seen" style={{ display: 'inline-flex', alignItems: 'center', gap: '.25rem', marginTop: '.25rem', marginLeft: app.seenApply && app.employerStage ? '.35rem' : 0, fontFamily: 'var(--mono)', fontSize: 'var(--fs-meta)', fontWeight: 500, textTransform: 'uppercase', letterSpacing: '.06em', color: 'var(--text-3)', border: '1px solid currentColor', borderRadius: 999, padding: '.125rem .5rem' }}>
                <Icon name="mail" size={13} /> From email: {label[String(last.type)] || 'update'}
              </div>
            )
          })()}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '.25rem', flexShrink: 0 }}>
          {app.score != null && (
            <span style={{ fontFamily: 'var(--mono)', fontSize: 'var(--fs-meta)', color: app.score >= 70 ? 'var(--green)' : app.score >= 40 ? 'var(--amber)' : 'var(--red)', fontWeight: 500 }}>{app.score}</span>
          )}
          {ghostRate != null && ghostRate > 0.3 && !PREP_STAGES.includes(app.stage) && (
            <span style={{ fontFamily: 'var(--mono)', fontSize: 'var(--fs-meta)', color: ghostRate > 0.55 ? 'var(--red)' : 'var(--amber)', background: ghostRate > 0.55 ? 'rgba(239,68,68,.08)' : 'rgba(245,158,11,.08)', border: `1px solid ${ghostRate > 0.55 ? 'rgba(239,68,68,.2)' : 'rgba(245,158,11,.2)'}`, borderRadius: 4, padding: '.125rem .25rem', marginTop: '.125rem' }}>
              <Icon name={ghostRate > 0.55 ? 'ghost' : 'triangle-alert'} size={12} /> {Math.round(ghostRate * 100)}% ghost
            </span>
          )}
          <span style={{ fontFamily: 'var(--mono)', fontSize: 'var(--fs-meta)', color: 'var(--muted)', background: 'var(--raised)', border: '1px solid var(--line)', borderRadius: 4, padding: '.125rem .25rem' }}>Day {days}</span>
          {sync === 'saving' && <span className={`${s.sync} ${s.syncSaving}`} role="status">Saving…</span>}
          {sync === 'unsynced' && (
            <button type="button" className={`${s.sync} ${s.syncOff}`} onClick={e => { e.stopPropagation(); onRetry(app.id) }} title="This change is saved on this device but has not reached your account yet. Tap to send it again.">
              Not synced · Retry
            </button>
          )}
          {isActive && (
            <button type="button" className={s.toggle} aria-expanded={expanded} onClick={e => { e.stopPropagation(); setExpanded(!expanded) }}>
              {expanded ? '▲ Close' : 'Update ▼'}
            </button>
          )}
        </div>
      </div>

      {/* Stage control — six buttons on wide screens, chip + "Next: … →" on phones. */}
      {isActive && <StagePipeline stage={app.stage} onStage={st => onUpdate(app.id, { stage: st })} />}
      {nextLine && <div className={s.nextCheck}>{nextLine}</div>}
      {isActive && <LayoffNote company={app.company} compact />}
      {fastOutcome(app) && (
        <div className={s.fast}>
          That was fast — double-check the date?
          <button type="button" className={s.fastBtn} onClick={e => { e.stopPropagation(); onEdit(app) }}>Check the date</button>
        </div>
      )}

      {isActive && PREP_STAGES.includes(app.stage) && (
        <InterviewPrep appId={app.id} company={app.company} role={app.role} interviewAt={interviewAt(app)} isPro={isPro} autoBuild={autoPrep} lead={leadPrep}
          jobId={app.jobId} stage={app.stage} onSchedule={iso => onSchedule(app.id, iso)} />
      )}

      {/* A hiring event the person said they are going to: its date before, "How did it go?" after. */}
      <EventPlan app={app} onAnswer={onEventAnswer} />

      {/* Check-in: asked on the application it is about, not in a separate stack above the list. The event's own
          question goes first — one question on a card at a time. */}
      {check && eventStage(app) !== 'ask' && <CheckIn check={check} onAnswer={onAnswer} onSnooze={onSnooze} ghostRate={intel?.ghost_rate} avgWaitDays={intel?.avg_wait_days} />}

      {/* Ghost Watch — time-aware verdict from this company's real Seen data */}
      {watch && (
        <div style={{
          marginTop: '.5rem', fontFamily: 'var(--body)', fontSize: 'var(--fs-meta)', lineHeight: 1.6, borderRadius: 7, padding: '.5rem .75rem',
          color: watch.tone === 'danger' ? 'var(--red)' : watch.tone === 'warn' ? 'var(--amber)' : 'var(--muted)',
          background: watch.tone === 'danger' ? 'rgba(239,68,68,.07)' : watch.tone === 'warn' ? 'rgba(245,158,11,.06)' : 'var(--raised)',
          border: `1px solid ${watch.tone === 'danger' ? 'rgba(239,68,68,.2)' : watch.tone === 'warn' ? 'rgba(245,158,11,.2)' : 'var(--line)'}`,
        }}>
          <Icon name={watch.tone === 'danger' ? 'ghost' : watch.tone === 'warn' ? 'clock' : 'check'} size={13} className={s.watchIcon} /> {watch.text}
        </div>
      )}

      {/* Terminal status badge */}
      {!isActive && (
        <div style={{ marginTop: '.5rem' }}>
          <span className={`status-pill ${app.status}`}>{app.status.charAt(0).toUpperCase() + app.status.slice(1)}</span>
        </div>
      )}

      {/* Meta row */}
      <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap', marginTop: '.5rem', alignItems: 'center', minHeight: 24 }}>
        <span style={{ fontFamily: 'var(--mono)', fontSize: 'var(--fs-meta)', color: 'var(--muted)' }}>Applied {fmt(app.appliedAt)}</span>
        {app.platform && <span style={{ fontFamily: 'var(--mono)', fontSize: 'var(--fs-meta)', color: 'var(--muted)' }}>via {app.platform}</span>}
        {listing && (listing.internal
          // A listing posted on Seen: its page is /jobs/<id> here, so open it in the app.
          ? <Link href={listing.href} onClick={e => e.stopPropagation()} style={linkStyle}>View listing →</Link>
          : <a href={listing.href} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} style={linkStyle}>View listing →</a>)}
      </div>

      {/* The employer edited the listing after this application went in — dated so the applicant
          knows the posting they read may have changed. */}
      {app.listingEditedAt && Date.parse(app.listingEditedAt) > app.appliedAt && (
        <div style={{ marginTop: '.5rem', fontFamily: 'var(--mono)', fontSize: 'var(--fs-meta)', color: 'var(--amber)' }}>
          <Icon name="pencil" size={13} /> Listing edited by the employer {fmt(Date.parse(app.listingEditedAt))} — after you applied
        </div>
      )}

      {/* Messages on an Apply-on-Seen application: from the employer (interview time, a number to
          call, …) and the applicant's own withdrawal note. Stored once, on the employer's copy. */}
      {!!app.messages?.length && (
        <div style={{ marginTop: '.75rem', display: 'flex', flexDirection: 'column', gap: '.5rem' }}>
          {app.messages.map((m, i) => (
            <div key={i} style={{ borderRadius: 9, padding: '.5rem .75rem', background: m.from === 'employer' ? 'rgba(59,130,246,.08)' : 'var(--raised)', border: `1px solid ${m.from === 'employer' ? 'rgba(59,130,246,.25)' : 'var(--line)'}` }}>
              <div style={{ fontFamily: 'var(--mono)', fontSize: 'var(--fs-meta)', color: m.from === 'employer' ? 'var(--blue)' : 'var(--muted)', marginBottom: '.25rem' }}>
                {m.from === 'employer' ? app.company : m.withdrawal ? 'You · withdrew' : 'You'} · {fmt(Date.parse(m.at))}
              </div>
              {m.text
                ? <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--white)', lineHeight: 1.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{m.text}</div>
                : <div style={{ fontSize: 'var(--fs-meta)', color: 'var(--muted)' }}>Withdrew without a note.</div>}
            </div>
          ))}
        </div>
      )}

      {/* Actions — shown when expanded. Outcomes (reported to Seen once, as the ONE community report per
          terminal outcome) are kept apart from managing the record (Edit / Delete file nothing). */}
      {isActive && expanded && (
        <div className={`app-actions ${s.panel}`} onClick={e => e.stopPropagation()}>
          <div className={s.label}>What happened?</div>
          <div className={s.actRow}>
            <button type="button" className={`${s.act} ${s.actGreen}`} onClick={() => { onUpdate(app.id, { status: 'hired', stage: 'Offer' }); setExpanded(false) }}><Icon name="trophy" size={15} />Got the job</button>
            <button type="button" className={`${s.act} ${s.actRed}`} onClick={() => { onUpdate(app.id, { status: 'ghosted' }); setExpanded(false) }}><Icon name="ghost" size={15} />Ghosted</button>
            <button type="button" className={`${s.act} ${s.actQuiet}`} onClick={() => { onUpdate(app.id, { status: 'rejected' }); setExpanded(false) }}><Icon name="circle-x" size={15} />Rejected</button>
          </div>
          {/* Phones: the pipeline is a chip + "Next"; jumping to any stage happens here. */}
          <div className={s.moveRow} style={{ flexDirection: 'column' }}>
            <div className={s.label}>Move to stage</div>
            <div className={s.actRow} style={{ marginBottom: '.75rem' }}>
              {STAGES.filter(st => st !== app.stage).map(st => (
                <button key={st} type="button" className={s.act} onClick={() => { onUpdate(app.id, { stage: st }); setExpanded(false) }}>→ {st}</button>
              ))}
            </div>
          </div>
          <div className={s.label}>This record</div>
          <div className={s.manage}>
            <button type="button" className={s.act} onClick={() => onEdit(app)}><Icon name="pencil" size={15} />Edit</button>
            <button type="button" className={`${s.act} ${s.actQuiet}`} onClick={() => setDeleting(true)} title="Added by mistake? Delete files nothing."><Icon name="trash-2" size={15} />Delete</button>
            <button type="button" className={`${s.act} ${s.actRed}`} onClick={() => setWithdrawing(true)}><Icon name="undo-2" size={15} />Withdraw</button>
          </div>
          <div style={{ fontFamily: 'var(--body)', fontSize: 'var(--fs-meta)', color: 'var(--dim)', marginTop: '.5rem', lineHeight: 1.5 }}>
            Delete = added by mistake, nothing is filed. Withdraw = you pulled out; the card stays.
          </div>
        </div>
      )}
      {!isActive && (
        <div className={s.actRow} style={{ marginTop: '.75rem' }}>
          {app.status !== 'withdrawn' && (
            <button
              type="button"
              className={s.act}
              onClick={() => onShare(app)}
            >
              <Icon name="image" size={15} />Share outcome card
            </button>
          )}
          <button type="button" className={`${s.act} ${s.actQuiet}`} onClick={() => setDeleting(true)}><Icon name="trash-2" size={15} />Delete</button>
        </div>
      )}
      {withdrawing && <WithdrawModal app={app} onClose={() => setWithdrawing(false)} onWithdrawn={onReload} />}
      {deleting && (
        <ConfirmDialog
          title="Delete this application?"
          body={<span style={{ overflowWrap: 'anywhere' }}>Removes <b style={{ color: 'var(--white)' }}>{app.company} · {app.role}</b> from your tracker. Nothing is sent to Seen or to {app.company} — no report, no review. Use this for entries added by mistake.</span>}
          confirmLabel="Delete"
          busyLabel="Deleting…"
          onConfirm={async () => { await onRemove(app.id); setDeleting(false) }}
          onClose={() => setDeleting(false)}
        />
      )}
    </div>
  )
}

function CheckIn({ check, onAnswer, onSnooze, ghostRate, avgWaitDays }: {
  check: DueCheck
  onAnswer: (appId: string, checkType: CheckType, data: Record<string, unknown>) => void
  onSnooze: (appId: string, checkType: CheckType) => void
  ghostRate?: number
  avgWaitDays?: number
}) {
  const { app, checkType, daysElapsed, q } = check
  // tone: good = a step forward (green) · neutral = nothing has happened yet (no ghost icon, no colour —
  // "Still nothing" with a 👻 read as if it filed a ghosting, audit 3 M6) · end = an outcome.
  const answers: Array<{ label: string; icon?: IconName; data: Record<string, unknown>; tone?: 'good' | 'neutral' }> = []
  if (checkType === 'response_check') {
    answers.push({ icon: 'circle-check', label: 'Got a response', data: { got_response: true, response_type: 'unknown', days_to_response: daysElapsed }, tone: 'good' })
    answers.push({ icon: 'calendar', label: 'Interview', data: { got_response: true, response_type: 'interview', days_to_response: daysElapsed }, tone: 'good' })
    answers.push({ icon: 'hourglass', label: 'Not yet', data: { got_response: false, not_yet: true }, tone: 'neutral' })
    answers.push({ icon: 'circle-x', label: 'Rejected', data: { got_response: true, response_type: 'rejection', days_to_response: daysElapsed } })
    answers.push({ icon: 'ghost', label: 'Ghosted', data: { got_response: false, response_type: 'ghosted', days_to_response: daysElapsed } })
    answers.push({ icon: 'undo-2', label: 'I withdrew', data: { got_response: false, response_type: 'withdrew', withdrew: true, days_to_response: daysElapsed } })
  } else if (checkType === 'interview_check') {
    answers.push({ icon: 'circle-check', label: 'Had an interview', data: { had_interview: true, interview_type: 'interview' }, tone: 'good' })
    answers.push({ icon: 'phone', label: 'Phone screen', data: { had_interview: true, interview_type: 'phone_screen' }, tone: 'good' })
    answers.push({ icon: 'hourglass', label: 'Not yet', data: { had_interview: false, ended: false, not_yet: true }, tone: 'neutral' })
    answers.push({ icon: 'circle-x', label: 'Rejected', data: { had_interview: false, ended: true, outcome: 'rejected' } })
    answers.push({ icon: 'undo-2', label: 'I withdrew', data: { had_interview: false, ended: true, outcome: 'withdrew', withdrew: true } })
  } else {
    answers.push({ icon: 'trophy', label: 'Got an offer', data: { outcome: 'offer' }, tone: 'good' })
    answers.push({ icon: 'hourglass', label: 'Still waiting', data: { outcome: 'active' }, tone: 'neutral' })
    answers.push({ icon: 'circle-x', label: 'Rejected', data: { outcome: 'rejected' } })
    answers.push({ icon: 'ghost', label: 'Ghosted', data: { outcome: 'ghosted' } })
    answers.push({ icon: 'undo-2', label: 'I withdrew', data: { outcome: 'withdrew', withdrew: true } })
  }
  const showGhost = ghostRate != null && ghostRate > 0.4 && checkType === 'response_check'

  return (
    <div className="app-check" onClick={e => e.stopPropagation()}>
      <div className="app-check-head">
        {/* The milestone, not the card's age: "Day 30 check-in · day 31" (audit 3 M7). */}
        <span className="app-check-tag"><span className="app-check-dot" />{checkLabel(check)}</span>
        <button type="button" className="app-check-later" style={{ minHeight: 44, minWidth: 44, margin: '-.5rem -.25rem -.5rem 0' }} onClick={() => onSnooze(app.id, checkType)} title="Ask me again tomorrow">Later</button>
      </div>
      <div className="app-check-q">{q}</div>
      {showGhost && (
        <div className="app-check-note">
          {app.company} ghosts {Math.round(ghostRate! * 100)}% of applicants{avgWaitDays ? `, usually by day ${avgWaitDays}` : ''}.
        </div>
      )}
      <div className="app-check-opts">
        {answers.map(a => (
          <button key={a.label} type="button" className={`app-check-opt${a.tone === 'good' ? ' hi' : ''}${a.tone === 'neutral' ? ' ' + s.neutral : ''}`} style={{ minHeight: 44 }} onClick={() => onAnswer(app.id, checkType, a.data)}>
            {a.icon && <Icon name={a.icon} size={15} />}{a.label}
          </button>
        ))}
      </div>
    </div>
  )
}

function TrackerPage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { isLoggedIn, isSeeker, ready, token } = useAuth()
  const [apps, setApps] = useState<Application[]>([])
  const [loading, setLoading] = useState(true)
  // Mounted on a hard load (session not yet read): the prerendered first frame is already on screen,
  // so the guest page that replaces it must not play the page entrance a second time.
  const [afterFirstFrame] = useState(!ready)
  // The account's rows could not be read: show the error + Retry and this device's local copy, never
  // "0 TOTAL · No applications yet" (R-1).
  const [loadFailed, setLoadFailed] = useState(false)
  // The outcome card opens ONLY from the finished card's "Share outcome card" button — never by itself
  // after an outcome is recorded (share cards are retired as a growth lever, owner 2026-10-24; phone
  // round 2026-11-02: a full-screen share sheet opened over a rejection just logged).
  const [outcomeApp, setOutcomeApp] = useState<Application | null>(null)
  const [showManual, setShowManual] = useState(false)
  const [showSurvey, setShowSurvey] = useState(false)
  // Survey source: prefer the résumé-based survey (asks about the user's past employers from
  // their résumé); fall back to the tracked-application survey only when there's no résumé data.
  const [surveyMode, setSurveyMode] = useState<'resume' | 'tracker'>('resume')
  const [creditsEarned, setCreditsEarned] = useState(0)
  const [editing, setEditing] = useState<Application | null>(null)
  // Edit hit a 409: the form re-opens on the account's latest copy with this notice (audit 3 M5).
  const [editNotice, setEditNotice] = useState('')
  const [editKey, setEditKey] = useState(0)
  // The open card is part of the URL (?app=<id>, replaced in place): Back from a company page, a report
  // or the listing lands on the tracker with the same card open (owner 2026-11-01: "be more like Indeed").
  const [expandedId, setExpandedIdState] = useState('')
  const setExpandedId = useCallback((id: string) => {
    setExpandedIdState(id)
    replaceParam('app', id || null)
  }, [])
  const [confirmClear, setConfirmClear] = useState(false)
  const [confirmDupes, setConfirmDupes] = useState(false)
  const [highlightId, setHighlightId] = useState('')
  const highlightedRef = useRef('')
  const [updateInsight, setUpdateInsight] = useState<{ title: string; body: string; color: string } | null>(null)
  const [companyScores, setCompanyScores] = useState<Record<string, ScoreIntel>>({})
  // Writes in flight, per card (H5 "Saving…"); everything else comes from the record (AppStore.syncState).
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set())
  const markSaving = useCallback((id: string, on: boolean) => setSaving(prev => {
    const next = new Set(prev)
    if (on) next.add(id); else next.delete(id)
    return next
  }), [])
  // List controls (audit 3 M11): attention-first by default, a text filter, ten at a time.
  const [sortMode, setSortMode] = useState<SortMode>('attention')
  const [filterText, setFilterText] = useState('')
  const [visible, setVisible] = useState(PAGE_SIZE)

  useEffect(() => {
    if (!ready) return // wait for the session to resolve — redirecting early bounced signed-in users
    // A guest tracks on this device (GuestTracker below) — never a "Welcome back" sign-in wall for
    // someone who has never had an account (conversion audit 2026-10-24).
    if (!isLoggedIn) {
      // A link to ONE account card (a check-in email, a purchase return) opened without a session —
      // usually an email app's own browser: sign in, then come straight back to that card. Guest
      // cards are `app_<ts>` ids and stay on this device's tracker.
      const target = searchParams?.get('app') || searchParams?.get('prep') || ''
      if (isDbId(target)) router.replace(loginHref(`/tracker?app=${encodeURIComponent(target)}`))
      return
    }
    if (!isSeeker) { router.replace('/'); return }
  }, [ready, isLoggedIn, isSeeker, router, searchParams])

  // ?add=1 (the dashboard's "+ Track application") opens the add-application form directly.
  // &company=<name>&stage=Interview (a company page's "Got an interview at X? Get your prep") fills the
  // company in and saves the card at the Interview stage, so its prep offer is on it straight away.
  const [addPreset, setAddPreset] = useState<{ company: string; interview: boolean }>({ company: '', interview: false })
  useEffect(() => {
    if (searchParams?.get('add') !== '1') return
    setAddPreset({ company: cleanCompany(searchParams.get('company')), interview: searchParams.get('stage') === 'Interview' })
    setShowManual(true)
    // Handled once: a later URL change (opening a card writes ?app=) must not reopen the form.
    try {
      const u = new URL(window.location.href)
      for (const k of ['add', 'company', 'stage']) u.searchParams.delete(k)
      window.history.replaceState(null, '', `${u.pathname}${u.search}${u.hash}`)
    } catch { /* ignore */ }
  }, [searchParams])

  // The card that just reached an interview (a stage move or a check-in answer): its Interview Prep
  // leads, opened and scrolled to — the moment the offer is for (owner decision 2026-10-25).
  const [leadPrepId, setLeadPrepId] = useState('')
  // How many Interview Prep panels are open: the phone's floating button hides while one is (round 3: it
  // covered the prep's fine print).
  const [prepOpen, setPrepOpen] = useState(0)
  useEffect(() => {
    const on = (e: Event) => setPrepOpen(n => Math.max(0, n + ((e as CustomEvent<{ open: boolean }>).detail?.open ? 1 : -1)))
    window.addEventListener('seen:prep-toggle', on)
    return () => window.removeEventListener('seen:prep-toggle', on)
  }, [])

  // Pro access decides whether a card's Interview Prep builds right away or offers the $9.99 pack.
  const [isPro, setIsPro] = useState(false)
  const refreshPro = useCallback(() => {
    if (!isLoggedIn) return Promise.resolve()
    return _sync('get_credits').then((d) => { const data = d as { pro?: boolean } | null; setIsPro(!!data?.pro) }).catch(() => {})
  }, [isLoggedIn])
  useEffect(() => { refreshPro() }, [refreshPro])

  // Back from buying Interview Prep (?prep=<card>&purchase=interview&session_id=…): confirm the purchase
  // (the webhook may not have landed yet — the confirm shares its idempotency claim), refresh Pro, then
  // open that card's prep. The query is cleared so a reload does not confirm twice.
  const [prepReturn, setPrepReturn] = useState('')
  const prepHandled = useRef(false)
  useEffect(() => {
    if (!ready || !isLoggedIn || prepHandled.current) return
    const prep = searchParams?.get('prep') || ''
    const sid = searchParams?.get('session_id') || ''
    const purchase = searchParams?.get('purchase') || ''
    const bought = purchase === 'interview' || purchase === 'pass30'
    if (!prep && !bought) return
    prepHandled.current = true
    const done = () => {
      if (prep) setPrepReturn(prep)
      // The purchase query is cleared (a reload must not confirm twice); the card stays named in ?app=
      // so the list load reveals it however long the load takes or however far down it sits.
      try { window.history.replaceState(null, '', prep ? `/tracker?app=${encodeURIComponent(prep)}` : '/tracker') } catch { /* ignore */ }
      if (prep) { highlightedRef.current = ''; if (appsRef.current.length) revealRef.current(prep, appsRef.current, true) }
    }
    if (bought && sid.startsWith('cs_')) {
      aiHeaders()
        .then(h => fetch('/api/stripe?action=confirm', { method: 'POST', headers: h, body: JSON.stringify({ session_id: sid }) }))
        .then(r => r.json().catch(() => ({})))
        .then((d: { ok?: boolean }) => {
          const what = purchase === 'pass30' ? 'Your Job Search Pass is on' : 'Interview Prep is unlocked'
          if (d?.ok) showToast(prep ? `${what} — building your prep now.` : `${what} — open any interview card and press Build my prep.`)
          return refreshPro()
        })
        .catch(() => {})
        .finally(done)
    } else {
      done()
    }
  }, [ready, isLoggedIn, searchParams, refreshPro])

  // Inbox Autopilot's status arrives inside `load` (one call at mount, not two); undefined = not loaded
  // yet, null = the bundle could not carry it (the panel then asks for itself).
  const [inboxStatus, setInboxStatus] = useState<unknown>(undefined)

  // Check-in answers given on this device before they reached the account (offline, or answered before
  // answers were stored on the application) are written onto the application now (H3).
  const pushLedger = useCallback(async (data: Application[]) => {
    let pushed = 0
    for (const a of data) {
      if (!isDbId(a.id)) continue
      const pending = EventStore.pendingLedger(a)
      if (!pending.length) continue
      const markers = pending.map(e => checkAnsweredEvent(e.type as CheckType, (e.data || {}) as Record<string, unknown>, daysSince(a.appliedAt, e.createdAt), e.createdAt))
      await AppStore.update(a.id, {}, true, { markers })
      pushed++
    }
    if (pushed) setApps(AppStore.loadSync())
  }, [])

  // Highlight one card and make sure it is on screen: it may sit past "Show 10 more" or under a filter,
  // so the list is opened as far as that card first (a new Day-0 card sorts after the waiting ones).
  const reveal = useCallback((id: string, data: Application[], open = false) => {
    setHighlightId(id)
    // A link that names the card opens it (its update buttons are what the email asked for).
    if (open && data.some(a => a.id === id && a.status === 'active')) setExpandedId(id)
    const due = new Set(EventStore.dueChecks(data).map(d => d.app.id))
    const at = sortApplications(data, 'attention', due).findIndex(a => a.id === id)
    setFilterText(''); setSortMode('attention')
    if (at >= 0) setVisible(v => Math.max(v, Math.ceil((at + 1) / PAGE_SIZE) * PAGE_SIZE))
    let tries = 0
    const find = () => {
      const el = document.getElementById(`app_${id}`)
      if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); setTimeout(() => setHighlightId(''), 2800); return }
      if (++tries < 40) setTimeout(find, 100) // up to 4 s for the list to render on a slow phone
    }
    setTimeout(find, 300)
  }, [setExpandedId])

  const loadApps = useCallback(async () => {
    const { apps: data, synced, inbox } = await AppStore.loadResult(isLoggedIn)
    setApps(data)
    if (inbox !== undefined) setInboxStatus(inbox)
    setLoadFailed(!synced)
    setLoading(false)
    if (synced && isLoggedIn) {
      const { conflicts } = AppStore.lastLoad
      if (conflicts.length) showToast(`${conflicts.length === 1 ? 'A change' : `${conflicts.length} changes`} made on this device lost to a newer one from another device — showing the latest.`)
      void pushLedger(data)
    }
    // Highlight + scroll to one card: the one just added (?new=1 — the DB returns it first), or the
    // one a notification points at (#app_<id>, from the bell in the Nav).
    // ?app=<id> (a check-in email, the command palette, a purchase return, Back to an open card) opens it too.
    const hashId = typeof window !== 'undefined' && window.location.hash.startsWith('#app_') ? window.location.hash.slice(5) : ''
    const qs = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null
    const appId = qs?.get('app') || qs?.get('prep') || ''
    const target = hashId && data.some(a => a.id === hashId) ? hashId
      : appId && data.some(a => a.id === appId) ? appId
      : qs?.get('new') === '1' && data.length > 0 ? data[0].id : ''
    if (target && highlightedRef.current !== target) {
      highlightedRef.current = target
      reveal(target, data, target === appId || target === hashId)
    }
  }, [isLoggedIn, pushLedger, reveal])
  // For the purchase-return effect, which can finish before or after the list load.
  const appsRef = useRef<Application[]>([]); appsRef.current = apps
  const revealRef = useRef(reveal); revealRef.current = reveal

  // The phone "+" hides while the list scrolls down (reading) and returns on scroll up / near the top.
  const [fabTucked, setFabTucked] = useState(false)
  useEffect(() => {
    let last = window.scrollY
    let settle: ReturnType<typeof setTimeout> | null = null
    const onScroll = () => {
      const y = window.scrollY
      if (settle) clearTimeout(settle)
      // Comes back the moment the scroll pauses (round 1: it stayed hidden until the very top on a phone).
      settle = setTimeout(() => setFabTucked(false), 900)
      if (Math.abs(y - last) < 8) return
      setFabTucked(y > last && y > 120)
      last = y
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => { window.removeEventListener('scroll', onScroll); if (settle) clearTimeout(settle) }
  }, [])

  // Back to the tracker lands where the list was scrolled — unless the URL names a card to jump to.
  const [deepLinked] = useState(() => typeof window !== 'undefined' && (/[?&](app|prep|new)=/.test(window.location.search) || window.location.hash.startsWith('#app_')))
  useScrollMemory(!loading && !deepLinked)

  // A notification tapped while already on the tracker changes only the hash — re-run the jump.
  useEffect(() => {
    const onHash = () => { if (window.location.hash.startsWith('#app_')) loadApps() }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [loadApps])

  useEffect(() => {
    if (!isLoggedIn) return
    loadApps()
  }, [isLoggedIn, loadApps])

  // A new filter or order starts from the top ten again.
  useEffect(() => { setVisible(v => (highlightedRef.current ? v : PAGE_SIZE)) }, [filterText, sortMode])

  useEffect(() => {
    if (!apps.length) return
    const cos = [...new Set(apps.map(a => a.company.toLowerCase().trim()).filter(Boolean))].slice(0, 50)
    fetch('/api/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'batch_scores', names: cos }),
    })
      .then(r => r.ok ? r.json() : { scores: {} })
      .then((d: { scores?: Record<string, Partial<{ [K in keyof ScoreIntel]: ScoreIntel[K] | null }> & { gradeable?: boolean | null }> }) => {
        if (!d.scores) return
        // Grade gate (lib/gradeGate.ts): only companies with ≥5 real reports supply ghost rates /
        // wait times to the tracker's watches, badges and check-ins.
        const graded: Record<string, ScoreIntel> = {}
        for (const [k, v] of Object.entries(d.scores)) {
          if (isGradeableScore(v) && typeof v.ghost_rate === 'number') {
            graded[k] = { ghost_rate: v.ghost_rate, overall_score: v.overall_score, report_count: v.report_count ?? 0, ...(typeof v.avg_wait_days === 'number' ? { avg_wait_days: v.avg_wait_days } : {}), ...(v.first_party_report_count != null ? { first_party_report_count: v.first_party_report_count } : {}), ...(v.data_source != null ? { data_source: v.data_source } : {}) }
          }
        }
        setCompanyScores(graded)
      })
      .catch(() => {})
  }, [apps])

  // The server answered "no such application for this account" (removed on another device, 410/404):
  // the store already dropped the local copy; say so once and show the account's real list.
  const REMOVED_ELSEWHERE = 'That application was removed on another device — your list is up to date.'

  /** What a failed / refused write tells the user (H5 — never silent). */
  const sayResult = (r: UpdateResult, what = 'That change') => {
    if (r.status === 'failed') showToast(`${what} didn’t reach your account — it’s kept on this device. Tap “Not synced · Retry” on the card.`)
    else if (r.status === 'stale') showToast('Updated on another device — showing the latest.')
    else if (r.status === 'gone') showToast(REMOVED_ELSEWHERE)
  }

  // Stage / status moves and check-in answers. The card moves at once; the write is queued per card
  // (AppStore.update) and its result is shown — a failed one stays on the card as "Not synced · Retry".
  const handleUpdate = async (id: string, changes: Partial<Application>, opts: UpdateOptions = {}): Promise<UpdateResult> => {
    const origApp = apps.find(a => a.id === id)
    // Reached an interview just now (a stage move or a check-in "Interview" / "Had an interview"): lead with its prep.
    if (origApp && changes.stage && PREP_STAGES.includes(changes.stage) && !PREP_STAGES.includes(origApp.stage) && (changes.status ?? origApp.status) === 'active') setLeadPrepId(id)
    setApps(prev => prev.map(a => (a.id === id ? { ...a, ...changes } : a)))
    markSaving(id, true)
    const r = await AppStore.update(id, changes, isLoggedIn, opts)
    markSaving(id, false)
    const after = AppStore.loadSync()
    setApps(after)
    sayResult(r, changes.stage ? `Moving it to ${changes.stage}` : 'That update')
    // Never a community report or an outcome card for a row that no longer exists.
    if (r.status === 'gone') { await loadApps(); return r }
    if (r.status === 'stale') return r
    // The ONE community report per terminal outcome (hired included — "Got the job" never reached
    // the company's score before). A withdrawal is the applicant's move, not the company's: no report.
    if (origApp && (changes.status === 'ghosted' || changes.status === 'rejected' || changes.status === 'hired')) {
      const outcome = changes.status
      // quick_submit requires a signed-in user — without the Bearer token every one of
      // these community reports 401'd silently and the tracker→intel flywheel fed nothing.
      // The application's own (account) id rides along so the server can reward the report with Pro
      // days ("Report and get Pro", lib/server/growthRewards.js): it reads the row itself, by id and
      // user, and judges its age from the row. The reward line is shown when the answer comes back.
      const appId = isDbId(id) ? id : null
      token().then(tok => {
        if (!tok) return
        fetch('/api/reports', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
          body: JSON.stringify({ action: 'quick_submit', company: origApp.company, outcome, role: origApp.role, city: origApp.location || '', ...(appId ? { application_id: appId } : {}) }),
        })
          .then(res => (res.ok ? res.json() : null))
          .then((d: { reward?: Parameters<typeof showReportReward>[0]; held?: boolean } | null) => {
            if (!d) return
            // A second report on the same company within 30 days is held (anti-gaming): it is saved for the
            // record but never counted, so the company page will not show it (round 3: "Report saved" ×3, page unchanged).
            if (d.held) showToast(`Saved to your tracker. Seen already counts a report from you for ${origApp.company} this month, so this one won't change its grade.`)
            else if (!d.reward) showToast(`Report saved — it counts toward ${origApp.company}’s grade.`)
            if (d.reward) showReportReward(d.reward)
          })
          .catch(() => {})
      }).catch(() => {})
    }
    return r
  }

  // "How did the hiring event go?" (lib/tracker/eventPlan.js): the answer is kept on the application and moves the card.
  const handleEventAnswer = async (id: string, answer: string) => {
    const a = EVENT_ANSWERS[answer as keyof typeof EVENT_ANSWERS]
    if (!a) return
    await handleUpdate(id, { ...a.changes } as Partial<Application>, { markers: [eventAnsweredEvent(answer) as HiringEvent] })
  }

  // The interview date from the prep panel: an interview_scheduled event on the application (synced with it).
  const handleSchedule = async (id: string, iso: string) => {
    const ev = { id: `ev_${Date.now()}`, type: 'interview_scheduled', date: Date.now(), source: 'user' as const, confidence: 'high' as const, data: { at: iso } }
    await handleUpdate(id, {}, { markers: [ev] })
  }

  const handleRetry = async (id: string) => {
    markSaving(id, true)
    const r = await AppStore.retry(id, isLoggedIn)
    markSaving(id, false)
    setApps(AppStore.loadSync())
    if (r.status === 'ok') showToast('Synced to your account.')
    else if (r.status === 'failed') showToast('Still can’t reach your account — it stays on this device and syncs when the connection is back.')
    else sayResult(r)
    if (r.status === 'gone') await loadApps()
  }

  const handleCheckInsight = async (app: Application, checkType: string, data: Record<string, unknown>) => {
    // Fetch company score for context-aware insight
    let score: { ghost_rate: number; avg_wait_days: number; overall_score: number } | null = null
    try {
      const r = await fetch('/api/reports', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: app.company }),
      })
      const d = await r.json()
      if (d.score && isGradeableScore(d.score)) score = d.score
    } catch {}

    const days = daysSince(app.appliedAt)

    if (checkType === 'response_check') {
      const rt = data.response_type as string
      // "⏳ Not yet" carries no response_type. It used to fall through to "✅ Response received —
      // {company} responded in N days" (two willingness-to-pay testers hit it, 2026-10-25): nothing
      // happened, so nothing is announced. A rejection is not a "response received" either.
      if (data.not_yet || data.got_response === false && !rt) return
      if (rt === 'rejection') {
        setUpdateInsight({
          title: 'Rejection logged',
          body: `${app.company} answered after ${days} days. A rejection still counts as hearing back — it goes into their response record.`,
          color: 'rgba(156,163,175,0.12)',
        })
      } else if (rt === 'ghosted') {
        const ghostPct = score ? Math.round(score.ghost_rate * 100) : null
        setUpdateInsight({
          title: 'Ghost documented',
          body: ghostPct != null
            ? `${app.company} has a ${ghostPct}% ghost rate. You're not alone — this data helps warn other applicants.`
            : `Ghosting logged after ${days} days. This adds to the public record for ${app.company}.`,
          color: 'rgba(156,163,175,0.15)',
        })
      } else if (rt === 'interview') {
        const avgWait = score?.avg_wait_days || null // null = no wait data for this company; never invent one
        setUpdateInsight({
          title: 'Interview unlocked — you\'re ahead',
          body: avgWait
            ? `You reached the interview stage at ${app.company} in ${days} days. Applicants there wait about ${avgWait} days just for a first response. Your interview prep is on the card.`
            : `You reached the interview stage at ${app.company} in ${days} days. Your interview prep is on the card — see what happened to others who interviewed there.`,
          color: 'var(--accent-tint)',
        })
      } else if (rt !== 'withdrew') {
        const avgWait = score?.avg_wait_days || null
        setUpdateInsight({
          title: 'Response received',
          body: avgWait
            ? (days <= avgWait
                ? `${app.company} responded in ${days} days — faster than their ${avgWait}-day average.`
                : `Response took ${days} days vs their ${avgWait}-day average. Logged.`)
            : `${app.company} responded in ${days} days. Logged — this becomes part of their response-time record.`,
          color: 'rgba(16,185,129,0.1)',
        })
      }
    } else if (checkType === 'interview_check') {
      if (data.interview_type) {
        setUpdateInsight({
          title: 'Interview stage confirmed',
          body: `You\'re in the interview stage at ${app.company} after ${days} days. Most applications never get this far. Your interview prep is on the card.`,
          color: 'var(--accent-tint)',
        })
      }
    } else if (checkType === 'outcome_check') {
      const outcome = data.outcome as string
      if (outcome === 'ghosted') {
        setUpdateInsight({
          title: 'Final outcome: Ghosted',
          body: `${app.company} went silent after ${days} days. Outcome card coming next — your experience will be visible to future applicants.`,
          color: 'rgba(156,163,175,0.12)',
        })
      }
    }
  }

  // Delete (the card's own confirm already happened): AppStore.remove is awaited, then the list
  // reloads. Nothing is reported — a typo must never become a company review.
  const handleRemove = async (id: string) => {
    await AppStore.remove(id, isLoggedIn && isDbId(id))
    await loadApps()
  }

  // Edit: only the fields that changed go to AppStore.update (→ update_application). No event, no report.
  // A 409 re-opens the form on the account's latest copy instead of overwriting it (M5).
  const handleEditSave = async (values: FormValues) => {
    if (!editing) return
    const changes = editChanges(editing, values)
    if (!Object.keys(changes).length) { setEditing(null); setEditNotice(''); return }
    markSaving(editing.id, true)
    const r = await AppStore.update(editing.id, changes, isLoggedIn)
    markSaving(editing.id, false)
    setApps(AppStore.loadSync())
    if (r.status === 'stale' && r.server) {
      setEditing(r.server)
      setEditNotice('Updated on another device — showing the latest. Make your change again if it still applies.')
      setEditKey(k => k + 1)
      return
    }
    setEditing(null); setEditNotice('')
    if (r.status === 'gone') { showToast(REMOVED_ELSEWHERE); await loadApps() }
    else if (r.status === 'failed') showToast('Saved on this device — it didn’t reach your account yet. Tap “Not synced · Retry” on the card.')
  }

  // "Share outcome card" on a finished card: the card's own outcome sheet, here, on request only. (It used
  // to route to /report?auto=1, which filed the outcome a second time on the way to the same card.)
  const handleShare = (app: Application) => setOutcomeApp(app)

  // A check-in answer is DATA ON THE APPLICATION (H3): a check_answered marker plus whatever it means
  // for the stage/status, in ONE update_application call — so the next device knows it was answered
  // and the dashboard's response rate counts it. The device ledger keeps a copy for offline use.
  const handleCheckAnswer = (appId: string, checkType: CheckType, data: Record<string, unknown>) => {
    const app = apps.find(a => a.id === appId)
    if (!app) return
    // Pass the app's identity onto the event — _submitAsReport files a community report
    // from it, and without company/role the server rejected every day-30 outcome.
    EventStore.add({ appId, type: checkType, data, company: app.company, role: app.role, location: app.location, platform: app.platform })
    handleCheckInsight(app, checkType, data)
    const markers = [checkAnsweredEvent(checkType, data, daysSince(app.appliedAt))]
    let changes: Partial<Application> = {}
    let ensureEvent: string | undefined
    if (data.withdrew) {
      // "I withdrew" used to be recorded as REJECTED and filed against the company as a rejection.
      changes = { status: 'withdrawn' }
    } else if (checkType === 'outcome_check') {
      const outcome = data.outcome as string
      if (outcome === 'offer') changes = { status: 'hired', stage: 'Offer' }
      else if (outcome === 'rejected') changes = { status: 'rejected', stage: 'Rejected' }
      else if (outcome === 'ghosted') changes = { status: 'ghosted' }
    } else if (checkType === 'response_check') {
      const rt = data.response_type as string
      if (rt === 'ghosted') changes = { status: 'ghosted' }
      else if (rt === 'rejection') changes = { status: 'rejected', stage: 'Rejected' }
      else if (rt === 'interview') changes = raise(app, 'Interview')
      // "Got a response": the company engaged — recorded as response_received, the card at least Viewed.
      else if (data.got_response) { changes = raise(app, 'Viewed'); ensureEvent = 'response_received' }
    } else if (checkType === 'interview_check') {
      const it = data.interview_type as string
      if (data.ended && (data.outcome as string) === 'rejected') changes = { status: 'rejected', stage: 'Rejected' }
      else if (it === 'phone_screen') changes = raise(app, 'Phone Screen')
      else if (it === 'interview') changes = raise(app, 'Interview')
    }
    void handleUpdate(appId, changes, { markers, ensureEvent })
  }

  // "Later": a check_snoozed event on the application (so another device holds the question too) and
  // the card says when it comes back.
  const handleSnooze = (appId: string, checkType: CheckType) => {
    const until = EventStore.snooze(appId, checkType)
    void handleUpdate(appId, {}, { markers: [checkSnoozedEvent(checkType, until)] })
  }

  // Only OPEN duplicates of the same company+role are dupes (lib/stores/applicationDupes); a finished
  // application at the same company last year is history, not a duplicate. The ORIGINAL (oldest) copy
  // is kept — it carries the first applied date and the event history (audit 3 L3).
  const clearDupes = async () => {
    const { removed } = splitOpenDuplicates(AppStore.loadSync())
    // AWAITED before the reload: firing the deletes and reloading at once let the reload's SELECT win
    // the race and bring the duplicates straight back.
    for (const a of removed) await AppStore.remove(a.id, isLoggedIn && isDbId(a.id)).catch(() => {})
    setConfirmDupes(false)
    await loadApps()
    showToast(`Removed ${removed.length} duplicate${removed.length === 1 ? '' : 's'} — kept the original of each.`)
  }

  // Session unresolved → a guest's page (the browser holds no stored session) or the account
  // skeleton (it does), chosen by CSS from html.has-session before React knows (app/layout.tsx). The
  // guest tracker stays mounted in the same slot once the session resolves to "no one", so its form
  // never re-mounts. First account load in flight → the page's own skeleton, never a blank (R-2).
  if (!ready || !isLoggedIn) {
    return (
      <>
        <div className={ready ? undefined : 'guest-first'}><GuestTracker still={afterFirstFrame} /></div>
        {!ready && <div className="session-first"><TrackerSkeleton /></div>}
      </>
    )
  }
  if (isSeeker && loading) return <TrackerSkeleton />
  if (!isSeeker) return null

  const active = apps.filter(a => a.status === 'active')
  const ghosted = apps.filter(a => a.status === 'ghosted')
  const hired = apps.filter(a => a.status === 'hired')
  const rejected = apps.filter(a => a.status === 'rejected')
  const withdrawn = apps.filter(a => a.status === 'withdrawn')
  const dueChecks = EventStore.dueChecks(apps)
  const checkByApp = new Map(dueChecks.map(d => [d.app.id, d]))
  const dueIds = new Set(checkByApp.keys())
  const shownApps = filterApplications(sortApplications(apps, sortMode, dueIds), filterText)
  const pageApps = shownApps.slice(0, visible)
  // Housekeeping is for a LIST: with one card "Clear all" beside it read as a threat (phone audit
  // 2026-10-23), and "Clear dupes" only means something when there is a duplicate to clear.
  const openDupes = splitOpenDuplicates(apps).removed.length
  const firstChecked = shownApps.find(a => checkByApp.has(a.id))
  const syncOf = (a: Application): SyncState => (saving.has(a.id) ? 'saving' : AppStore.syncState(a, isLoggedIn))

  // The form closes at once (H5): the card is on the list before the account answers; a slow or failed
  // save shows on the card ("Saving…" / "Not synced · Retry"), never as a form held open for 15 s.
  const handleManualAdd = async (values: FormValues) => {
    const id = 'app_' + Date.now()
    const pending = AppStore.add({ ...toNewApplication(values), ...(addPreset.interview ? { stage: 'Interview' } : {}), id }, isLoggedIn)
    if (addPreset.interview) setLeadPrepId(id)
    markSaving(id, true)
    const now = AppStore.loadSync()
    setApps(now)
    setShowManual(false)
    setAddPreset({ company: '', interview: false })
    reveal(now.some(a => a.id === id) ? id : (now.find(a => a.company.toLowerCase() === values.company.trim().toLowerCase() && a.role.toLowerCase() === values.role.trim().toLowerCase())?.id || id), now)
    const r = await pending
    markSaving(id, false)
    setApps(AppStore.loadSync())
    if (r.id !== id) { setHighlightId(h => (h === id ? r.id : h)); setLeadPrepId(l => (l === id ? r.id : l)) }
    if (r.duplicate) showToast(`${values.company.trim()} · ${values.role.trim()} is already on your list.`)
    else if (!r.synced) showToast('Saved on this device — it didn’t reach your account yet. It syncs on its own, or tap “Not synced · Retry”.')
  }
  const anyWeekOld = apps.some(a => daysSince(a.appliedAt) >= 7)

  return (
    <>
    {/* Add / Edit — one form (components/tracker/ApplicationForm) */}
    {showManual && (
      <ApplicationForm title={addPreset.interview ? 'Track your interview' : 'Track application'} initial={{ ...emptyForm(), company: addPreset.company }} submitLabel="Add to tracker →" busyLabel="Adding…" onSubmit={handleManualAdd} onClose={() => { setShowManual(false); setAddPreset({ company: '', interview: false }) }} />
    )}
    {editing && (
      <ApplicationForm key={editKey} title={`Edit · ${editing.company}`} initial={formFromApplication(editing)} notice={editNotice} submitLabel="Save changes" busyLabel="Saving…" onSubmit={handleEditSave} onClose={() => { setEditing(null); setEditNotice('') }} />
    )}
    {confirmClear && (
      <ConfirmDialog
        title="Remove every application?"
        body={`Clears all ${apps.length} from your tracker and your account. Nothing is reported. This cannot be undone.`}
        confirmLabel="Remove all"
        busyLabel="Removing…"
        onConfirm={async () => { await AppStore.clear(isLoggedIn); setApps([]); setConfirmClear(false) }}
        onClose={() => setConfirmClear(false)}
      />
    )}
    {confirmDupes && (
      <ConfirmDialog
        title={`Remove ${openDupes} duplicate${openDupes === 1 ? '' : 's'}?`}
        body={`Open applications to the same company for the same role are duplicates. The original of each — its first applied date and history — is kept; the later ${openDupes === 1 ? 'copy is' : 'copies are'} removed. Nothing is reported.`}
        confirmLabel={`Remove ${openDupes}`}
        busyLabel="Removing…"
        onConfirm={clearDupes}
        onClose={() => setConfirmDupes(false)}
      />
    )}
    {outcomeApp && (
      <OutcomeCard
        app={outcomeApp}
        onClose={() => setOutcomeApp(null)}
        // The other tracked companies' letters (same batch_scores the cards read) so a hired post
        // can compare honestly: "The other 3 places I applied were a C or worse".
        otherGrades={Object.entries(companyScores).filter(([k]) => k !== outcomeApp.company.toLowerCase().trim()).map(([, v]) => gradeLetter(v.overall_score))}
      />
    )}
    <div className="page-full">
      <div className={s.body} style={{ maxWidth: 1000, margin: '0 auto', padding: '2.5rem 1rem', width: '100%', boxSizing: 'border-box' }}>

        {/* Header — shared shell header: crumb back to the dashboard, title, actions. On phones the
            action lives in the floating button above the tab bar instead (never a tab-bar item). */}
        <PageHeader
          className={s.hdr}
          eyebrow="Application tracker"
          title="My applications"
          sub="Your applications sync to your account. Seen checks in with you at day 7, 14 and 30."
          actions={apps.length > 0 ? <button type="button" className={`${s.act} ${s.actPrimary} ${s.deskOnly}`} onClick={() => setShowManual(true)}>+ Track application</button> : undefined}
        />

        {loadFailed && (
          <div style={{ marginBottom: '1.25rem' }}>
            <LoadError
              what="your applications from your account"
              detail={apps.length ? `Seen could not be reached. The ${apps.length} below are what this device last synced; edits you make now sync when the connection is back.` : 'Seen could not be reached, so this list does not reflect your account yet.'}
              onRetry={() => { setLoading(true); void loadApps() }}
              retrying={loading}
            />
          </div>
        )}

        {/* Inbox Autopilot — forwarded job emails keep these cards up to date (hidden until it is live). Its
            working panel sits up here; while it is off, the promo sits UNDER the list (one line on a fresh
            account): nothing promotional above the first application card (phone round 2026-11-02). */}
        <InboxAutopilot apps={apps} token={token} onAppsChanged={loadApps} status={inboxStatus} />

        {/* Stats — tiles on wide screens; one line on phones so the cards come first */}
        {apps.length > 0 && (
          <div className={`${s.statLine} ${s.phoneOnly}`} aria-label="Totals">
            <b>{active.length}</b> active<span className={s.sep}>·</span><b>{hired.length}</b> hired<span className={s.sep}>·</span><b>{ghosted.length}</b> ghosted
            {rejected.length > 0 && <><span className={s.sep}>·</span><b>{rejected.length}</b> rejected</>}
            {withdrawn.length > 0 && <><span className={s.sep}>·</span><b>{withdrawn.length}</b> withdrawn</>}
          </div>
        )}
        {/* Only once there is a list: a row of zeros is not information, and under a failed load it would
            still read as "you have no applications" (R-1). */}
        {apps.length > 0 && (
        <div className={`${s.statTiles} ${s.deskOnly}`}>
          {[
            { label: 'Total', n: apps.length },
            { label: 'Active', n: active.length },
            { label: 'Hired', n: hired.length },
            { label: 'Ghosted', n: ghosted.length },
            { label: 'Rejected', n: rejected.length },
            ...(withdrawn.length ? [{ label: 'Withdrawn', n: withdrawn.length }] : []),
          ].map(s => (
            <div key={s.label} className="tracker-stat">
              <span className="tracker-stat-n">{s.n}</span>
              <span className="tracker-stat-l">{s.label}</span>
            </div>
          ))}
        </div>
        )}

        {/* Funnel visualization — needs enough applications to mean anything */}
        {apps.length >= 5 && (
          <div className={s.after} style={{ marginBottom: '1.5rem', background: 'var(--raised)', border: '1px solid var(--line2)', borderRadius: 12, padding: '1rem 1.25rem' }}>
            <div style={{ fontFamily: 'var(--mono)', fontSize: 'var(--fs-meta)', textTransform: 'uppercase', letterSpacing: '.09em', color: 'var(--dim)', marginBottom: '.75rem' }}>Application Funnel</div>
            <div className="funnel">
              {(() => {
                const stageLevel = (s: string) => ['Applied', 'Viewed', 'Phone Screen', 'Interview', 'Final Round', 'Offer'].indexOf(s)
                // Screened = the company engaged: moved past Applied, or ended with a decision (hired/rejected).
                // Ghosted and withdrawn applications never got a screen.
                // The same "responded" the dashboard uses (lib/stores/outcomes) — a check-in "Got a response" counts.
                const screened = apps.filter(a => stageLevel(a.stage) >= 1 || responded(a)).length
                const interviewed = apps.filter(a => stageLevel(a.stage) >= 3 || a.status === 'hired').length
                return [
                  { label: 'Applied', n: apps.length, color: 'var(--blue)' },
                  { label: 'Screened', n: screened, color: 'var(--accent)' },
                  { label: 'Interview', n: interviewed, color: 'var(--amber)' },
                  { label: 'Hired', n: hired.length, color: 'var(--green)' },
                ].map(s => (
                  <div className="funnel-stage" key={s.label}>
                    <div className="funnel-label">{s.label}</div>
                    <div className="funnel-bar-wrap">
                      <div className="funnel-bar-fill" style={{ width: apps.length ? `${Math.round(s.n / apps.length * 100)}%` : '0%', background: s.color }} />
                    </div>
                    <div className="funnel-pct">{s.n}</div>
                  </div>
                ))
              })()}
            </div>
            {ghosted.length > 0 && (
              <div className="funnel-ghost-note" style={{ marginTop: '.5rem' }}><Icon name="ghost" size={13} /> {ghosted.length} ghosted before responding</div>
            )}
          </div>
        )}

        {/* Ghost risk alerts — proactive, shown before check prompts */}
        {(() => {
          const atRisk = active.filter(a => {
            const score = companyScores[a.company.toLowerCase().trim()]
            // Needs a real ghost rate AND a real wait time — no 21-day stand-in (that number was invented).
            if (!score || score.ghost_rate < 0.5 || !score.avg_wait_days) return false
            const days = getDaysSince(a.appliedAt)
            const avgWait = score.avg_wait_days
            // In the danger window: past 7 days but not yet 2x avg wait
            return days >= 7 && days < avgWait * 2
          })
          if (!atRisk.length) return null
          return (
            <div style={{ marginBottom: '1.25rem', background: 'rgba(239,68,68,.05)', border: '1px solid rgba(239,68,68,.2)', borderRadius: 12, padding: '1rem 1rem' }}>
              <div style={{ fontFamily: 'var(--mono)', fontSize: 'var(--fs-meta)', textTransform: 'uppercase', letterSpacing: '.09em', color: 'var(--red)', marginBottom: '.75rem', display: 'flex', alignItems: 'center', gap: '.5rem' }}>
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--red)', display: 'inline-block' }} />
                {atRisk.length} application{atRisk.length > 1 ? 's' : ''} at ghost risk
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '.5rem' }}>
                {atRisk.slice(0, 3).map(a => {
                  const score = companyScores[a.company.toLowerCase().trim()]!
                  const days = getDaysSince(a.appliedAt)
                  const avgWait = score.avg_wait_days || 0 // atRisk already requires a real value
                  const daysLeft = Math.max(0, avgWait - days)
                  return (
                    <div key={a.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '.75rem' }}>
                      <div>
                        <span style={{ fontFamily: 'var(--body)', fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--white)' }}>{a.company}</span>
                        <span style={{ fontFamily: 'var(--mono)', fontSize: 'var(--fs-meta)', color: 'var(--muted)', marginLeft: '.5rem' }}>{a.role}</span>
                      </div>
                      <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        <div style={{ fontFamily: 'var(--mono)', fontSize: 'var(--fs-meta)', color: 'var(--red)', fontWeight: 500 }}>
                          {Math.round(score.ghost_rate * 100)}% ghost rate
                        </div>
                        <div style={{ fontFamily: 'var(--mono)', fontSize: 'var(--fs-meta)', color: 'var(--muted)' }}>
                          {daysLeft > 0 ? `~${daysLeft}d to ghost point` : `past ghost window (day ${days})`}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )
        })()}

        {/* Update insight — shown after answering a check card */}
        {updateInsight && (
          <div style={{ marginBottom: '1.25rem', background: updateInsight.color, border: '1px solid rgba(255,255,255,0.1)', borderRadius: 12, padding: '1rem 1rem', animation: 'fadeUp .3s ease backwards', display: 'flex', gap: '.75rem', alignItems: 'flex-start' }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontFamily: 'var(--body)', fontSize: 'var(--fs-sm)', fontWeight: 600, color: 'var(--white)', marginBottom: '.25rem' }}>{updateInsight.title}</div>
              <div style={{ fontFamily: 'var(--body)', fontSize: 'var(--fs-meta)', color: 'var(--sub)', lineHeight: 1.7 }}>{updateInsight.body}</div>
            </div>
            <button type="button" aria-label="Dismiss" onClick={() => setUpdateInsight(null)} style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: 'var(--fs-meta)', minWidth: 44, minHeight: 44, margin: '-.5rem -.5rem -.5rem 0', flexShrink: 0 }}>✕</button>
          </div>
        )}

        {/* Check-ins live on each application's card. Up here: one line saying how many are
            waiting, which jumps to the first one in list order. */}
        {firstChecked && (
          <button
            type="button"
            className="check-count"
            style={{ minHeight: 44 }}
            onClick={() => document.getElementById(`app_${firstChecked.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
          >
            <span className="app-check-dot" />
            {dueChecks.length} application{dueChecks.length > 1 ? 's' : ''} waiting on a quick check-in
            <span className="check-count-go">Go to first ↓</span>
          </button>
        )}

        {/* Empty state — the whole screen on a fresh account: one sentence, the page's ONE filled button, a
            text link to the other way in (Apply on a job). Never shown for a failed load. */}
        {apps.length === 0 && !loadFailed && (
          <div className={`${s.empty} ${s.emptyCard}`} data-testid="tracker-empty">
            <div className={s.emptyIcon}><Icon name="list-checks" size={28} /></div>
            <div style={{ fontFamily: 'var(--body)', fontSize: 'var(--fs-lead)', fontWeight: 600, color: 'var(--white)', marginBottom: '.5rem' }}>No applications yet</div>
            <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--sub)', lineHeight: 1.6, maxWidth: 420, margin: '0 auto' }}>Add one you already sent, or hit Apply on a job here and it lands on this list by itself.</div>
            <div className={s.emptyBtns}>
              <button type="button" className={`${s.act} ${s.actPrimary}`} onClick={() => setShowManual(true)}>+ Track application</button>
            </div>
            <Link href="/jobs" className={s.textLink}>Browse jobs →</Link>
          </div>
        )}

        {/* Application cards */}
        {/* List controls (M11): attention-first by default, filter, ten at a time. */}
        {apps.length > 1 && (
          <div className={s.tools} role="search" aria-label="List controls">
            <label className={s.toolField}>
              <span className={s.toolLabel}>Sort</span>
              <select className={s.select} value={sortMode} onChange={e => setSortMode(e.target.value as SortMode)} aria-label="Sort applications">
                {SORT_MODES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </label>
            <label className={`${s.toolField} ${s.toolGrow}`}>
              <span className={s.toolLabel}>Filter</span>
              <input autoComplete="off" className={s.input} type="search" value={filterText} onChange={e => setFilterText(e.target.value)} placeholder="Company, role, city or stage" aria-label="Filter applications" maxLength={80} />
            </label>
            <span className={s.toolCount} aria-live="polite">
              {filterText.trim() ? `${shownApps.length} of ${apps.length} match` : `${apps.length} tracked`}
            </span>
          </div>
        )}
        {apps.length > 0 && shownApps.length === 0 && (
          <div className={s.noMatch}>
            No application matches “{filterText.trim()}”.
            <button type="button" className={s.act} onClick={() => setFilterText('')}>Clear filter</button>
          </div>
        )}

        {apps.length > 0 && (
          <div id="trackerList" style={{ display: 'flex', flexDirection: 'column', gap: '.75rem' }}>
            {pageApps.map(app => (
              <div key={app.id} style={highlightId === app.id ? { borderRadius: 12, boxShadow: '0 0 0 2px var(--green)', transition: 'box-shadow 2.5s ease' } : undefined}>
                <AppCard app={app} expanded={expandedId === app.id} setExpanded={open => setExpandedId(open ? app.id : '')} onUpdate={handleUpdate} onEdit={a => { setEditNotice(''); setEditing(a) }} onRemove={handleRemove} onShare={handleShare} onReload={loadApps} intel={companyScores[app.company.toLowerCase().trim()]} check={checkByApp.get(app.id)} onAnswer={handleCheckAnswer} onSnooze={handleSnooze} sync={syncOf(app)} onRetry={handleRetry} isPro={isPro} autoPrep={prepReturn === app.id && isPro} leadPrep={leadPrepId === app.id} onSchedule={handleSchedule} onEventAnswer={handleEventAnswer} />
              </div>
            ))}
          </div>
        )}
        {shownApps.length > pageApps.length && (
          <button type="button" className={`${s.act} ${s.more}`} onClick={() => setVisible(v => v + PAGE_SIZE)}>
            Show {Math.min(PAGE_SIZE, shownApps.length - pageApps.length)} more <span className={s.moreN}>· {shownApps.length - pageApps.length} not shown</span>
          </button>
        )}

        {/* Survey CTA — under the list (never above the first card), once an application is a week old */}
        {anyWeekOld && !showSurvey && (
          <div
            className={`${s.after} ${s.surveyCta}`}
            role="button"
            tabIndex={0}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSurveyMode('resume'); setShowSurvey(true) } }}
            onClick={() => { setSurveyMode('resume'); setShowSurvey(true) }}
            style={{
              background: 'var(--accent-tint)',
              border: '1px solid var(--accent-line)',
              borderRadius: 10,
              padding: '.75rem 1rem',
              marginBottom: '.75rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '.75rem',
              cursor: 'pointer',
              transition: 'background .15s',
            }}
          >
            <div>
              <div style={{ fontFamily: 'var(--mono)', fontSize: 'var(--fs-meta)', color: 'var(--accent)', fontWeight: 500, marginBottom: '.125rem', display: 'flex', alignItems: 'center', gap: '.25rem' }}>
                <Icon name="sparkles" size={13} />
                {creditsEarned > 0 ? `You earned ${creditsEarned} credit${creditsEarned !== 1 ? 's' : ''} — keep going` : 'Earn up to 5 credits today'}
              </div>
              <div style={{ fontFamily: 'var(--mono)', fontSize: 'var(--fs-meta)', color: 'var(--sub)' }}>
                Share what happened with your applications — 90 sec, helps future job seekers
              </div>
            </div>
            <span style={{ fontFamily: 'var(--mono)', fontSize: 'var(--fs-meta)', color: 'var(--accent)', flexShrink: 0 }}>Start →</span>
          </div>
        )}
        {creditsEarned > 0 && !showSurvey && (
          <div className={s.after} style={{ fontFamily: 'var(--mono)', fontSize: 'var(--fs-meta)', color: 'var(--good-text)', textAlign: 'center', marginBottom: '.75rem' }}>
            <Icon name="check" size={13} /> +{creditsEarned} credits earned this session
          </div>
        )}

        {/* Housekeeping — under the list, out of the way of it; only once there is a list (≥2 cards). */}
        {apps.length > 1 && (
          <div className={`${s.house} ${s.after}`}>
            {openDupes > 0 && (
              <button type="button" className={`${s.act} ${s.actQuiet}`} onClick={() => setConfirmDupes(true)}>Clear {openDupes} duplicate{openDupes > 1 ? 's' : ''}</button>
            )}
            <button type="button" className={`${s.act} ${s.actQuiet}`} onClick={() => setConfirmClear(true)}>Clear all</button>
          </div>
        )}

      </div>
    </div>
    {/* Phones: a round "+" above the tab bar — tucked away while scrolling down so it never sits on a
        card's words, back on the first scroll up (owner 2026-11-01: "this button overlaps everything"). */}
    {apps.length > 0 && <div className={s.fabSpace} aria-hidden />}
    {apps.length > 0 && !showManual && !editing && !expandedId && prepOpen === 0 && (
      <button type="button" className={`${s.fab}${fabTucked ? ' ' + s.fabTucked : ''}`} onClick={() => setShowManual(true)} aria-label="Track application" title="Track application"><Icon name="plus" size={24} /></button>
    )}
    {showSurvey && surveyMode === 'resume' && (
      <ResumeSurveyModal
        onClose={() => setShowSurvey(false)}
        onCreditsEarned={(n) => { setCreditsEarned(n); setShowSurvey(false) }}
        // No résumé / no parsed employers / all past employers surveyed → fall back to the
        // tracked-application survey so the user can still earn.
        onExhausted={() => setSurveyMode('tracker')}
      />
    )}
    {showSurvey && surveyMode === 'tracker' && (
      <SurveyModal
        apps={apps}
        onClose={() => setShowSurvey(false)}
        onCreditsEarned={(n) => { setCreditsEarned(n); setShowSurvey(false) }}
      />
    )}
    </>
  )
}

function TrackerSkeleton() {
  return <div className="page-full"><div className={s.body} style={{ maxWidth: 1000, margin: '0 auto', padding: '2.5rem 1rem', width: '100%', boxSizing: 'border-box' }}><PageSkeleton label="Loading your applications" tiles={5} rows={4} /></div></div>
}

/** What the prerendered HTML paints (the page reads search params, so it renders on the client):
 *  the guest tracker's header for a browser with no stored session, the account skeleton otherwise. */
function TrackerFirstFrame() {
  return (
    <>
      <div className="guest-first"><GuestTrackerShell /></div>
      <div className="session-first"><TrackerSkeleton /></div>
    </>
  )
}

export default function TrackerPageWrapper() {
  return (
    <Suspense fallback={<TrackerFirstFrame />}>
      <TrackerPage />
    </Suspense>
  )
}
