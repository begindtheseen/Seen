'use client'
// An employer's own layoff notice, on its company page, in a listing's drawer and page, and on a tracked application
// (`compact`). It states the filing, where to check it, and one next step: who has many roles open near that site.
import Link from 'next/link'
import { dayLabel, hiringNearHref, noticeFacts } from '@/lib/jobs/layoffNotices.js'
import Icon from '@/components/ui/Icon'
import { useLayoffNotice } from './useLayoffs'
import s from './layoffs.module.css'

export default function LayoffNote({ company, compact = false }: { company: string; compact?: boolean }) {
  const found = useLayoffNotice(company)
  if (!found) return null
  const { notice: n, source, sites } = found
  const more = sites > 1 ? ` It is the latest of ${sites} in the last 90 days.` : ''
  const next = <Link href={hiringNearHref(n, source.name)} className={s.link}>See who is hiring a lot {n.city ? `near ${n.city}` : `in ${source.name}`}</Link>
  if (compact) {
    return (
      <p className={s.compact} data-testid="layoff-note">
        <Icon name="megaphone" size={14} />
        <span>Filed a layoff notice on {dayLabel(n.notice)}: {noticeFacts(n)}. {next}</span>
      </p>
    )
  }
  return (
    <section className={s.card} aria-label="Layoff notice" data-testid="layoff-note">
      <p className={s.head}><Icon name="megaphone" size={16} /> <b>Layoff notice</b> · filed {dayLabel(n.notice)}</p>
      <p className={s.line}>The notice to {source.name} states {noticeFacts(n)}.{more}</p>
      <p className={s.fine}>A notice covers one site and plans can change. Other teams may still be hiring. <a href={source.page} target="_blank" rel="noopener noreferrer" className={s.link}>Check the state’s list</a></p>
      <p className={s.line}>{next}</p>
    </section>
  )
}
