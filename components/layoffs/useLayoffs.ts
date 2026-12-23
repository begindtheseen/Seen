'use client'
// The recent layoff notices (GET /api/jobs?action=layoffs, held by the CDN), read once per tab however many cards ask.
// Labels only ever appear late or not at all: a failed read shows nothing and never blocks the page around it.
import { useEffect, useMemo, useState } from 'react'
import { noticesFor, type Notice } from '@/lib/jobs/layoffNotices.js'

export type LayoffState = { state: string; name: string; agency: string; page: string }
export type Layoffs = { notices: Notice[]; states: LayoffState[] }

let held: Layoffs | null = null
let reading: Promise<Layoffs | null> | null = null

function read(): Promise<Layoffs | null> {
  reading ||= fetch('/api/jobs?action=layoffs')
    .then(r => (r.ok ? r.json() : null))
    .then((d: Layoffs | null) => (held = d && Array.isArray(d.notices) && Array.isArray(d.states) ? d : null))
    .catch(() => null)
    .finally(() => { if (!held) reading = null })
  return reading
}

export function useLayoffs(): Layoffs | null {
  const [data, setData] = useState<Layoffs | null>(null)
  useEffect(() => {
    let live = true
    void (held ? Promise.resolve(held) : read()).then(d => { if (live && d) setData(d) })
    return () => { live = false }
  }, [])
  return data
}

/** This employer's latest notice and the state list it is on, or null. */
export function useLayoffNotice(company: string): { notice: Notice; source: LayoffState; sites: number } | null {
  const data = useLayoffs()
  return useMemo(() => {
    if (!data || !company) return null
    const own = noticesFor(company, data.notices)
    const source = own.length ? data.states.find(s => s.state === own[0].state) : undefined
    return source ? { notice: own[0], source, sites: own.length } : null
  }, [data, company])
}
