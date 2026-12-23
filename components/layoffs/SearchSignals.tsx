'use client'
// Above a search's results: who near the searched place has told the state about layoffs, and a one-tap filter for the
// employers with many roles open. The two facts sit side by side and neither is said to cause the other.
import Link from 'next/link'
import { DEMAND_MIN } from '@/lib/jobs/highDemand.js'
import { WINDOW_DAYS, employerName, noticesNear } from '@/lib/jobs/layoffNotices.js'
import type { SearchPlace } from '@/lib/hooks/useJobSearch'
import { Chip } from '@/components/ui/Badge'
import { companySlug } from '@/lib/cardCopy'
import { slugSegment } from '@/lib/safeHref.js'
import { useLayoffs } from './useLayoffs'
import s from './layoffs.module.css'

const SHOWN = 3

export default function SearchSignals({ place, placeLabel, demand, setDemand, demandCount }: {
  place: SearchPlace | null
  placeLabel: string
  demand: boolean
  /** Left out while the open-role counts are not loaded: the filter is not offered. */
  setDemand?: (v: boolean) => void
  demandCount: number | null
}) {
  const data = useLayoffs()
  const near = data && place ? noticesNear(data.notices, place) : []
  const chip = !!setDemand && (demand || (demandCount ?? 0) > 0)
  if (!near.length && !chip) return null
  const rest = near.length - SHOWN
  return (
    <div className={s.signals} data-testid="search-signals">
      {near.length > 0 && (
        <p className={s.signal}>
          <b>{near.length} employer{near.length === 1 ? '' : 's'} near {placeLabel}</b> filed a layoff notice in the last {WINDOW_DAYS} days:{' '}
          {near.slice(0, SHOWN).map((n, i) => (
            <span key={n.id}>{i > 0 && ', '}<Link href={`/company/${slugSegment(companySlug(employerName(n.company)))}`} prefetch={false} className={s.link}>{employerName(n.company)}</Link>{n.jobs ? ` (${n.jobs.toLocaleString('en-US')} ${n.jobs === 1 ? 'job' : 'jobs'})` : ''}</span>
          ))}
          {rest > 0 ? ` and ${rest} more.` : '.'}
        </p>
      )}
      {chip && setDemand && (
        <Chip selected={demand} onClick={() => setDemand(!demand)} icon="trending-up" data-testid="demand-chip" title={`Employers with ${DEMAND_MIN} or more different roles open in that state on Seen`}>
          {demand ? 'Showing high demand only' : `High demand · ${(demandCount ?? 0).toLocaleString('en-US')} listing${demandCount === 1 ? '' : 's'}`}
        </Chip>
      )}
    </div>
  )
}
