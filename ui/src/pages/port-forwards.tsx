import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  IconArrowsLeftRight,
  IconCopy,
  IconPlayerPlay,
  IconPlayerStop,
  IconTrash,
} from '@tabler/icons-react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'

import {
  FORWARDS_CHANGED,
  currentKubeContext,
  forwardUrl,
  inContext,
  listLiveForwards,
  loadSavedForwards,
  removeForwards,
  setForwardAutoStart,
  startForward,
  stopForward,
  type ForwardResource,
  type LiveForward,
  type SavedForward,
} from '@/lib/port-forward'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

export type PortForward = LiveForward

type Row = {
  id: string
  saved?: SavedForward
  live?: LiveForward
  resource: string
  namespace: string
  name: string
  local?: number
  remote?: number
  state: 'active' | 'connecting' | 'stopped' | 'error'
}

type Filter = 'all' | 'active' | 'stopped'

const POLL_MS = 3000
const KIND: Record<string, string> = { pods: 'Pod', services: 'Service', deployments: 'Deployment' }

function stateOf(live?: LiveForward): Row['state'] {
  if (!live) return 'stopped'
  if (live.error) return 'error'
  if (live.closed) return 'stopped'
  if (live.reconnecting) return 'connecting'
  return live.ready ? 'active' : 'connecting'
}

/** Join remembered forwards with what the backend is running right now. */
export function buildRows(saved: SavedForward[], live: LiveForward[]): Row[] {
  const bySession = new Map(live.map((l) => [l.sessionId, l]))
  const used = new Set<string>()
  // After DBX restarts, auto-started forwards have new session ids, so fall back
  // to the same target on the same local port (then the same target at all).
  const sameTarget = (s: SavedForward, l: LiveForward) =>
    !used.has(l.sessionId) && l.resource === s.resource && l.namespace === s.namespace && l.name === s.name
  const rows: Row[] = saved.map((s) => {
    const l =
      (s.sessionId ? bySession.get(s.sessionId) : undefined) ??
      live.find((x) => sameTarget(s, x) && x.ports?.some((p) => p.Local === s.local)) ??
      live.find((x) => sameTarget(s, x))
    if (l) used.add(l.sessionId)
    return {
      id: s.id,
      saved: s,
      live: l,
      resource: s.resource,
      namespace: s.namespace,
      name: s.name,
      local: l?.ports?.[0]?.Local ?? s.local,
      remote: s.remote,
      state: stateOf(l),
    }
  })
  for (const l of live) {
    if (used.has(l.sessionId)) continue
    rows.push({
      id: l.sessionId,
      live: l,
      resource: l.resource || 'pods',
      namespace: l.namespace || '',
      name: l.name || l.sessionId.slice(0, 8),
      local: l.ports?.[0]?.Local,
      remote: l.ports?.[0]?.Remote,
      state: stateOf(l),
    })
  }
  return rows
}

const DOT: Record<Row['state'], string> = {
  active: 'bg-green-500',
  connecting: 'bg-amber-500 animate-pulse',
  stopped: 'bg-muted-foreground/50',
  error: 'bg-destructive',
}

export function PortForwardsPage() {
  const [saved, setSaved] = useState<SavedForward[]>([])
  const [live, setLive] = useState<LiveForward[]>([])
  const [filter, setFilter] = useState<Filter>('all')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')

  const [elsewhere, setElsewhere] = useState(0)

  const load = useCallback(async () => {
    try {
      const [s, l, context] = await Promise.all([loadSavedForwards(), listLiveForwards(), currentKubeContext()])
      // Forwards of other contexts keep running; this page lists the current cluster's.
      setSaved(inContext(s, context))
      setLive(inContext(l, context))
      setElsewhere(l.filter((f) => f.context && f.context !== context && f.ready && !f.closed && !f.error).length)
      setError('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }, [])

  useEffect(() => {
    void load()
    const timer = setInterval(() => void load(), POLL_MS)
    const onChange = () => void load()
    window.addEventListener(FORWARDS_CHANGED, onChange)
    return () => {
      clearInterval(timer)
      window.removeEventListener(FORWARDS_CHANGED, onChange)
    }
  }, [load])

  const rows = useMemo(() => buildRows(saved, live), [saved, live])
  const counts = {
    all: rows.length,
    active: rows.filter((r) => r.state === 'active' || r.state === 'connecting').length,
    stopped: rows.filter((r) => r.state === 'stopped' || r.state === 'error').length,
  }
  const shown = rows.filter((r) =>
    filter === 'all'
      ? true
      : filter === 'active'
        ? r.state === 'active' || r.state === 'connecting'
        : r.state === 'stopped' || r.state === 'error'
  )

  const run = async (id: string, action: () => Promise<unknown>) => {
    setBusy(id)
    try {
      await action()
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(null)
      void load()
    }
  }

  const play = (row: Row) =>
    run(row.id, async () => {
      if (!row.saved) return
      const { forward } = await startForward({
        resource: row.saved.resource as ForwardResource,
        namespace: row.saved.namespace,
        name: row.saved.name,
        remote: row.saved.remote,
      })
      toast.success(`Forwarding ${forwardUrl(forward.local)} → ${row.name}:${row.saved.remote}`)
    })

  const stop = (row: Row) => run(row.id, () => stopForward(row.live?.sessionId))

  const remove = (row: Row) =>
    run(row.id, async () => {
      if (row.saved) await removeForwards([row.saved.id])
      else await stopForward(row.live?.sessionId)
    })

  const clearStopped = () =>
    run('clear', async () => {
      const ids = rows.filter((r) => r.saved && (r.state === 'stopped' || r.state === 'error')).map((r) => r.saved!.id)
      if (ids.length) await removeForwards(ids)
    })

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      toast.success(`Copied ${url}`)
    } catch {
      toast.error('Could not copy to clipboard')
    }
  }

  const chip = (value: Filter, label: string, count: number, tone?: string) => (
    <button
      type="button"
      onClick={() => setFilter(value)}
      aria-pressed={filter === value}
      className={cn(
        'rounded-full border px-3 py-0.5 text-sm transition-colors',
        filter === value ? 'border-foreground/40 bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground',
        tone
      )}
    >
      {label} {count}
    </button>
  )

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Port Forwards</h1>
        <div className="flex items-center gap-2">
          {chip('all', 'All', counts.all)}
          {chip('active', 'Active', counts.active, counts.active ? 'text-green-600 dark:text-green-400' : undefined)}
          {chip('stopped', 'Stopped', counts.stopped)}
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          disabled={!counts.stopped || busy !== null}
          onClick={() => void clearStopped()}
        >
          <IconTrash className="size-4" />
          Clear Stopped
        </Button>
      </div>

      {elsewhere > 0 && (
        <p className="text-sm text-muted-foreground">
          {elsewhere} more {elsewhere === 1 ? 'forward is' : 'forwards are'} running in other clusters. Switch cluster to see {elsewhere === 1 ? 'it' : 'them'}.
        </p>
      )}

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {rows.length === 0 && !error ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed p-10 text-center text-muted-foreground">
          <IconArrowsLeftRight className="size-8" />
          <p className="font-medium text-foreground">No port forwards yet</p>
          <p className="text-sm">
            Use the forward button on a Pod, Service or Deployment row. Forwards you start are remembered here.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-16">Status</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Namespace</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead>Ports</TableHead>
                <TableHead className="w-24">Auto-start</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((row) => {
                const running = row.state === 'active' || row.state === 'connecting'
                const url = row.local ? forwardUrl(row.local) : ''
                return (
                  <TableRow key={row.id}>
                    <TableCell>
                      <span
                        className={cn('inline-block size-2.5 rounded-full', DOT[row.state])}
                        title={row.live?.error || (row.live?.reconnecting ? `Reconnecting: ${row.live.lastError ?? 'connection lost'}` : row.state)}
                        aria-label={row.state}
                      />
                    </TableCell>
                    <TableCell className="font-medium">
                      <Link className="hover:underline" to={`/${row.resource}/${row.namespace}/${row.name}`}>
                        {row.name}
                      </Link>
                      {row.live?.pod && row.resource !== 'pods' && (
                        <div className="text-xs text-muted-foreground">via {row.live.pod}</div>
                      )}
                    </TableCell>
                    <TableCell>{row.namespace || '—'}</TableCell>
                    <TableCell>
                      <Badge variant="outline">{KIND[row.resource] ?? row.resource}</Badge>
                    </TableCell>
                    <TableCell>
                      <span className="inline-flex items-center gap-1.5 rounded bg-muted px-2 py-0.5 font-mono text-sm">
                        {row.local ?? '—'} <IconArrowsLeftRight className="size-3.5 opacity-60" /> {row.remote ?? '—'}
                      </span>
                      {row.state === 'error' && row.live?.error && (
                        <div className="mt-1 max-w-xs truncate text-xs text-destructive" title={row.live.error}>
                          {row.live.error}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <Switch
                        aria-label={`Auto-start ${row.name}`}
                        title="Start this forward automatically when the cluster connects"
                        checked={!!row.saved?.autoStart}
                        disabled={!row.saved || busy === row.id}
                        onCheckedChange={(value) => void run(row.id, () => setForwardAutoStart(row.saved!.id, value))}
                      />
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-0.5">
                        {running && url && (
                          <Button variant="ghost" size="icon" className="size-8" aria-label={`Copy ${url}`} title={`Copy ${url}`} onClick={() => void copy(url)}>
                            <IconCopy className="size-4" />
                          </Button>
                        )}
                        {running ? (
                          <Button variant="ghost" size="icon" className="size-8" aria-label="Stop" title="Stop" disabled={busy === row.id} onClick={() => void stop(row)}>
                            <IconPlayerStop className="size-4" />
                          </Button>
                        ) : (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-8 text-green-600 dark:text-green-400"
                            aria-label="Start"
                            title="Start"
                            disabled={busy === row.id || !row.saved}
                            onClick={() => void play(row)}
                          >
                            <IconPlayerPlay className="size-4" />
                          </Button>
                        )}
                        <Button variant="ghost" size="icon" className="size-8" aria-label="Delete" title="Delete" disabled={busy === row.id} onClick={() => void remove(row)}>
                          <IconTrash className="size-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
              {shown.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                    Nothing here.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  )
}
