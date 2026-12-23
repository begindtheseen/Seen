import { Suspense } from 'react'
import type { Metadata } from 'next'
import { pageMetadata } from '@/lib/seo'
import PageHeader from '@/components/shell/PageHeader'
import LayoffList from '@/components/layoffs/LayoffList'
import st from '@/components/layoffs/layoffs.module.css'
import { getLayoffNotices } from '@/lib/server/layoffRead'
import { dayLabel, fullNoticeShare, WINDOW_DAYS } from '@/lib/jobs/layoffNotices.js'

// /layoffs: layoff notices employers filed with their state, each linked to open listings nearby. Rendered per
// request from a six-hour cached read (lib/server/layoffRead.ts), so a failed read is never frozen into the page.
// The first read after a deploy waits on the slowest state (Florida, about 15 s), so the page streams it.
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export const metadata: Metadata = pageMetadata({
  title: 'Layoff notices in Florida, Illinois, Indiana, Maryland and Texas',
  description: `Layoff (WARN) notices employers filed with the state in the last ${WINDOW_DAYS} days, with open jobs near each one.`,
  path: '/layoffs',
  keywords: ['WARN notices', 'layoff notices', 'WARN Act list', 'layoffs near me'],
})

async function Notices() {
  const { notices, states } = await getLayoffNotices()
  const share = fullNoticeShare(notices)
  const unread = states.filter((s) => !s.readOn).map((s) => s.name)
  return (
    <>
      {notices.length > 0
        ? <LayoffList notices={notices} states={states} />
        : <p className={st.line}>The state lists could not be read just now. Try again in a few minutes, or open a state’s own list below.</p>}
      <section className={st.about} aria-labelledby="about-h">
        <h2 id="about-h" className={st.h2}>What a notice tells you</h2>
        <p>
          Federal law (the WARN Act) generally requires employers with 100 or more employees to give 60 days’ notice of a
          plant closing or mass layoff. Some states ask for more. Smaller employers and smaller cuts are often not covered,
          and the law allows shorter notice in some cases.
        </p>
        {share && <p>Of the {share.dated.toLocaleString('en-US')} notices here with a usable start date, {share.pct}% were filed at least 60 days ahead.</p>}
        <p>
          A notice is a plan, and plans change. It does not show who is hiring. The job links show open listings near the
          notice, from any employer.
        </p>
        <h2 className={st.h2}>Official lists</h2>
        {unread.length > 0 && <p>Not read just now: {unread.join(', ')}.</p>}
        <ul className={st.sources}>
          {states.map((s) => (
            <li key={s.state}>
              <a href={s.page} target="_blank" rel="noopener noreferrer">{s.agency}</a>
              {s.readOn && <span className={st.meta}> · read {dayLabel(s.readOn)}{s.state === 'IL' ? ' · posted monthly' : ''}</span>}
            </li>
          ))}
          <li>
            <a href="https://edd.ca.gov/en/jobs_and_training/Layoff_Services_WARN/" target="_blank" rel="noopener noreferrer">California EDD</a>
            <span className={st.meta}> · not included above</span>
          </li>
        </ul>
      </section>
    </>
  )
}

export default function LayoffsPage() {
  return (
    <div className="page-full">
      <div className={st.wrap}>
        <PageHeader
          eyebrow="Public record"
          title="Layoff notices, and the jobs open nearby"
          crumbLabel="Layoff notices"
          sub={`Notices employers filed with their state in the last ${WINDOW_DAYS} days.`}
        />
        <Suspense fallback={<p className={st.line} role="status">Reading the state lists…</p>}>
          <Notices />
        </Suspense>
      </div>
    </div>
  )
}
