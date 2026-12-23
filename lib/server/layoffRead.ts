// Server-only read behind /layoffs: each state's list, cached for six hours across instances (Next data cache), so
// the page costs a handful of requests a day and no database. A failed read THROWS inside the cache function, so it
// is never cached and the last good list keeps being served; a state with no good list yet is reported as unread.
import { unstable_cache } from 'next/cache'
import { LAYOFF_SOURCES, readState } from '@/lib/server/layoffSources.js'
import { recentNotices } from '@/lib/jobs/layoffNotices.js'
import { pacificDate } from '@/lib/time/pacific.js'
import type { Notice } from '@/lib/jobs/layoffNotices.js'

const cachedState = unstable_cache(
  async (state: string): Promise<{ readOn: string; rows: Notice[] }> => {
    const today = pacificDate()
    return { readOn: today, rows: recentNotices(await readState(state, today), today) }
  },
  ['seen-layoff-notices-v1'],
  { revalidate: 6 * 3600, tags: ['layoff-notices'] },
)

// A state that just failed is not asked again for ten minutes (per instance): without this, every visit would wait
// out the same timeout.
const RETRY_MS = 10 * 60_000
const failedAt = new Map<string, number>()

async function readOrNull(state: string, name: string) {
  if (Date.now() - (failedAt.get(state) ?? 0) < RETRY_MS) return null
  try {
    return await cachedState(state)
  } catch (e) {
    failedAt.set(state, Date.now())
    console.error(`[layoffs] ${name} not read:`, e instanceof Error ? e.message : e)
    return null
  }
}

export type LayoffState = { state: string; name: string; agency: string; page: string; readOn: string | null }

export async function getLayoffNotices(): Promise<{ notices: Notice[]; states: LayoffState[] }> {
  const reads = await Promise.all(LAYOFF_SOURCES.map(async (s) => {
    const got = await readOrNull(s.state, s.name)
    return { rows: got?.rows ?? [], state: { state: s.state, name: s.name, agency: s.agency, page: s.page, readOn: got?.readOn ?? null } }
  }))
  return { notices: recentNotices(reads.flatMap((r) => r.rows), pacificDate()), states: reads.map((r) => r.state) }
}
