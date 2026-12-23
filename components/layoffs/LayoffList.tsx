'use client'
// The /layoffs list: pick a state, name your job, open the listings near a notice or draft a first message.
// Filtering is local (the page ships the whole 90-day list); nothing typed here leaves the browser.
import { useMemo, useState } from 'react'
import Badge, { Chip } from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { TextArea, TextInput } from '@/components/ui/Field'
import { dayLabel, draftMessage, listingsHref, matchesText, placeOf, type Notice } from '@/lib/jobs/layoffNotices.js'
import type { LayoffState } from '@/lib/server/layoffRead'
import st from './layoffs.module.css'

const PAGE = 20

function Message({ n, stateName, title }: { n: Notice; stateName: string; title: string }) {
  const [affected, setAffected] = useState(false)
  const [edited, setEdited] = useState<string | null>(null)
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null)
  const text = edited ?? draftMessage(n, { affected, title, stateName })
  const choose = (v: boolean) => { setAffected(v); setEdited(null); setCopied(null) }
  const copy = () => navigator.clipboard.writeText(text).then(() => setCopied('yes'), () => setCopied('no'))
  return (
    <div className={st.message}>
      <div className={st.chips} role="group" aria-label="Who is writing">
        <Chip selected={!affected} onClick={() => choose(false)}>I don’t work there</Chip>
        <Chip selected={affected} onClick={() => choose(true)}>I work there</Chip>
      </div>
      <TextArea
        label="Message to an employer you want to work for" rows={14} className={st.draft} value={text}
        hint="Fill in the brackets, then send it yourself."
        onChange={(e) => { setEdited(e.target.value); setCopied(null) }}
      />
      <Button icon={copied === 'yes' ? 'check' : 'copy'} onClick={copy}>{copied === 'yes' ? 'Copied' : 'Copy message'}</Button>
      {copied === 'no' && <p className={st.meta} role="status">Copying is blocked here. Select the text and copy it.</p>}
    </div>
  )
}

function Row({ n, stateName, title }: { n: Notice; stateName: string; title: string }) {
  const [open, setOpen] = useState(false)
  const place = placeOf(n, stateName)
  return (
    <li className={st.card}>
      <div className={st.head}>
        <h3 className={st.company}>{n.company}</h3>
        {n.closing && <Badge>Closing</Badge>}
        {n.temporary && <Badge>Temporary</Badge>}
      </div>
      <p className={st.line}>
        {n.jobs ? `${n.jobs.toLocaleString('en-US')} ${n.jobs === 1 ? 'job' : 'jobs'} · ` : ''}{place}{!n.city && n.area ? ` (${n.area})` : ''}
      </p>
      <p className={st.meta}>Filed {dayLabel(n.notice)} · {n.start ? `Planned from ${dayLabel(n.start)}` : 'Start date unclear in the filing'}</p>
      <div className={st.actions}>
        <Button href={listingsHref(n, stateName, title)} prefetch={false}>{title ? 'Matching jobs' : 'Open jobs'} {n.city ? `near ${n.city}` : `in ${stateName}`}</Button>
        <Button variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Close message' : 'Draft a message'}</Button>
      </div>
      {open && <Message n={n} stateName={stateName} title={title} />}
    </li>
  )
}

export default function LayoffList({ notices, states }: { notices: Notice[]; states: LayoffState[] }) {
  const [state, setState] = useState('')
  const [text, setText] = useState('')
  const [title, setTitle] = useState('')
  const [shown, setShown] = useState(PAGE)
  const names = useMemo(() => new Map(states.map((s) => [s.state, s.name])), [states])
  const rows = useMemo(() => notices.filter((n) => (!state || n.state === state) && matchesText(n, text)), [notices, state, text])
  const pick = (v: string) => { setState(v); setShown(PAGE) }

  return (
    <section aria-labelledby="notices-h">
      <h2 id="notices-h" className={st.h2}>Recent notices</h2>
      <div className={st.chips} role="group" aria-label="State">
        <Chip selected={!state} onClick={() => pick('')}>All</Chip>
        {states.filter((s) => s.readOn).map((s) => <Chip key={s.state} selected={state === s.state} onClick={() => pick(s.state)}>{s.name}</Chip>)}
      </div>
      <div className={st.filters}>
        <TextInput label="Your job title" optional value={title} maxLength={80} placeholder="Warehouse lead" onChange={(e) => setTitle(e.target.value)} />
        <TextInput label="Company or city" optional value={text} maxLength={80} placeholder="Dallas" onChange={(e) => { setText(e.target.value); setShown(PAGE) }} />
      </div>
      <p className={st.meta} role="status">{rows.length.toLocaleString('en-US')} {rows.length === 1 ? 'notice' : 'notices'}</p>
      {rows.length === 0 && <p className={st.line}>No notice matches. Clear the company or city box, or pick another state.</p>}
      <ul className={st.list}>
        {rows.slice(0, shown).map((n) => <Row key={n.id} n={n} stateName={names.get(n.state) || n.state} title={title.trim()} />)}
      </ul>
      {rows.length > shown && <Button full onClick={() => setShown(shown + PAGE)}>Show {Math.min(PAGE, rows.length - shown)} more</Button>}
    </section>
  )
}
