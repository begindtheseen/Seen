import type { EventType, CheckType } from './constants'

export type AppStatus = 'active' | 'ghosted' | 'hired' | 'rejected' | 'withdrawn'

export interface HiringEvent {
  id: string
  type: EventType | CheckType | string
  date: number
  // 'email' = read from a forwarded employer email by Inbox Autopilot (lib/server/inbox/apply.js)
  source: 'user' | 'inferred' | 'admin_verified' | 'email' | 'seen_apply'
  confidence: number | 'low' | 'medium' | 'high'
  trust_weight?: number
  anomaly_flags?: string[]
  data?: Record<string, unknown>
}

export interface ApplicationMessage {
  from: 'employer' | 'applicant'
  at: string
  text: string
  withdrawal?: boolean
}

export interface Application {
  id: string
  jobId?: string
  company: string
  role: string
  location?: string
  platform?: string
  jobUrl?: string
  stage: string
  status: AppStatus
  score?: number
  waste?: number
  employerStage?: string
  /** Apply-on-Seen conversation (employer messages, the applicant's withdrawal note), oldest first. */
  messages?: ApplicationMessage[]
  /** Sent through Apply on Seen — the employer sees it (and a withdrawal) in their Seen inbox. */
  seenApply?: boolean
  /** When the employer last edited the listing (Seen-posted listings only). */
  listingEditedAt?: string
  appliedAt: number
  /** For a synced record: the account row's updated_at as last seen (the compare-and-set token). */
  updatedAt: number
  events: HiringEvent[]
  /** A change made on this device that has not reached the account yet (retried on load / "Retry"). */
  unsynced?: boolean
}

export interface UserProfile {
  id?: string
  // `type` is the legacy label; `account_type` is the NOT-NULL hard-separation column
  // (migration 050) that the signup trigger now also writes. isEmployer reads account_type
  // first (see lib/auth.tsx) so the two are consistent.
  type?: 'seeker' | 'employer'
  account_type?: 'seeker' | 'employer'
  name?: string
  email?: string
  city?: string
  experience?: string
  survey_completed?: boolean
  onboarding_survey?: string | Record<string, unknown>
  resume_text?: string | null
  resume_file_name?: string | null
  resume_word_count?: number | null
  updated_at?: string
  savedAt?: number
}

export interface SavedJob {
  job_id: string
  company: string
  role: string
  location?: string
  score?: number | null
  saved_at: string
  // Deep-link back to the original posting (parity: lets a saved listing reopen
  // to the real job board page even if it has aged out of our cache).
  apply_url?: string | null
  // Full listing captured AT SAVE TIME. This is what makes a saved listing always
  // reopen to the exact thing the user saved — independent of session cache or DB
  // expiry. Defined after Job below (interface order doesn't matter in TS).
  snapshot?: Job
}

// A job listing as normalized from /api/jobs search results.
// Shared by the /jobs search page, JobCache, and the /jobs/[id] detail route.
export interface Job {
  id: string
  title: string
  company: string
  location: string
  /** Remote search: how many per-city copies of this role were collapsed onto this row (api/jobs.js). */
  also_in?: number
  // null = UNRATED. We store a score only when it's earned from the listing's own signals;
  // a listing we can't score honestly carries null and renders an explicit "unrated" state
  // rather than a fabricated number. (Owner directive: "score for a reason or no score.")
  score: number | null
  waste: number | null
  level: string
  type: string
  source: string
  description: string
  salary: string | null
  apply_url: string | null
  availability_status?: string
  /** ISO timestamp of when the listing entered our corpus — powers the Posted filter. */
  posted_at?: string | null
  /** Paid Featured-employer placement (Engine E4) — badge + sorts first. Never a score change. */
  featured?: boolean
  /** Posted (or imported) directly on Seen by the employer — sorts ahead of aggregated listings. */
  employer_posted?: boolean
  /** The search named this listing's company — ranks first (lib/server/jobPriority.js). */
  company_match?: boolean
  /** Where candidates apply (employer-posted listings only): own site, on Seen, or both. */
  apply_mode?: 'external' | 'seen' | 'both'
  /** The employer last edited this listing (Seen-posted only). */
  edited_at?: string
  /** The employer closed this listing because they hired (jobs.status 'filled'). */
  filled?: boolean
  /** Factual, our-own-observation freshness descriptor (see lib/server/listingFreshness.js). */
  freshness?: ListingFreshness
  /** The posting says the employer takes and trains beginners ("paid training", "no experience required",
   *  "apprenticeship program" — lib/jobs/trainsBeginners.js). Data for a quiet "Paid training" note. */
  trains_beginners?: boolean
  /** The employer has many different roles open in the listing's state (lib/jobs/highDemand.js); null = it does not;
   *  absent = the counts were not loaded. */
  demand?: { roles: number; state: string } | null
  /** An upcoming dated event the posting announces (a hiring event, job fair, walk-in interviews…) —
   *  lib/jobs/hiringEvents.js. Null or absent when the posting announces none, or its dates have passed. */
  hiring_event?: PostingEvent | null
}

/** A hiring event read from a posting's own words (lib/jobs/hiringEvents.js listingHiringEvent). */
export interface PostingEvent {
  kind: string
  label: string
  /** The next date (ISO, YYYY-MM-DD) — the next weekly day for a recurring event. */
  next: string
  dates: string[]
  recurring: string | null
  time: string | null
  where: string | null
  virtual: boolean
  walkIn: boolean
  rsvp: boolean
  onTheSpot: boolean
  inviteOnly: boolean
}

/**
 * Literally-true observations of OUR data about a listing — never a claim about the employer.
 * `label` is a single factual sentence safe to render verbatim; '' when nothing is known.
 */
export interface ListingFreshness {
  daysListed: number | null
  daysSinceSeen: number | null
  reportCount: number
  isEmployerPosted: boolean
  freshness: 'fresh' | 'aging' | 'stale' | 'unknown' | 'employer'
  label: string
}

export interface CheckScheduleItem {
  type: CheckType
  day: number
  label: string
  q: string
}

export interface DueCheck {
  app: Application
  checkType: CheckType
  day: number
  daysElapsed: number
  label: string
  q: string
  overdue: number
}

export interface Badge {
  id: string
  icon: string
  label: string
  desc: string
}

export interface CompanyScore {
  overall_score: number
  risk_level: 'safe' | 'warn' | 'danger'
  response_rate: number
  ghost_rate: number
  unpaid_rate: number
  avg_rounds: number
  report_count: number
  avg_wait_days: number
  source?: string
}

export interface ResumeData {
  text: string
  fileName: string
  wordCount: number
}
