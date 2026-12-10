import { useMemo, useRef, useState, type PointerEvent, type WheelEvent } from 'react'
import { IconBox, IconChevronDown, IconChevronRight, IconFocusCentered, IconMinus, IconPlus, IconRefresh, IconSearch } from '@tabler/icons-react'
import type { Pod } from 'kubernetes-types/core/v1'
import { useNavigate } from 'react-router-dom'

import { useResources } from '@/lib/api'
import {
  buildDiagram,
  filterDiagram,
  KIND_ROUTE,
  type DiagramPod,
  type DiagramWorkload,
  type Health,
  type K8sObject,
} from '@/lib/resource-diagram'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NamespaceSelector } from '@/components/selector/namespace-selector'

const DOT: Record<Health, string> = {
  healthy: 'bg-green-500',
  warning: 'bg-amber-500',
  error: 'bg-red-500',
  idle: 'bg-muted-foreground/50',
}
const FRAME: Record<Health, string> = {
  healthy: 'border-green-500/40 bg-green-500/[0.06]',
  warning: 'border-amber-500/50 bg-amber-500/[0.07]',
  error: 'border-red-500/50 bg-red-500/[0.07]',
  idle: 'border-border bg-muted/30',
}
const BAR: Record<Health, string> = {
  healthy: 'border-l-green-500',
  warning: 'border-l-amber-500',
  error: 'border-l-red-500',
  idle: 'border-l-muted-foreground/40',
}

const MIN_ZOOM = 0.2
const MAX_ZOOM = 2
/** Above this many pods the diagram starts with namespaces folded so it stays fast. */
export const AUTO_COLLAPSE_PODS = 200
const clamp = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z))

function PodCard({ pod, onOpen }: { pod: DiagramPod; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      title={`${pod.name}\n${pod.reason} · ${pod.ready}/${pod.total} ready · restarts ${pod.restarts}`}
      className={cn(
        'w-52 rounded-md border border-l-4 bg-card px-3 py-2 text-left shadow-sm transition hover:ring-2 hover:ring-primary/40',
        BAR[pod.health]
      )}
    >
      <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        <span className={cn('size-2 rounded-full', DOT[pod.health])} />
        <IconBox className="size-3.5" />
        Pod
        <span className="ml-auto font-mono normal-case">
          {pod.ready}/{pod.total}
        </span>
      </div>
      <div className="mt-1 truncate text-sm font-medium">{pod.name}</div>
      {pod.health !== 'healthy' && (
        <div className="truncate text-[11px] text-muted-foreground">{pod.reason}</div>
      )}
    </button>
  )
}

function WorkloadBox({
  workload,
  open,
}: {
  workload: DiagramWorkload
  open: (path: string) => void
}) {
  return (
    <div className={cn('rounded-lg border p-3', FRAME[workload.health])}>
      <button
        type="button"
        className="mb-2 flex max-w-full items-center gap-2 text-left text-sm font-medium hover:underline"
        onClick={() => open(`/${KIND_ROUTE[workload.kind]}/${workload.namespace}/${workload.name}`)}
      >
        <span className={cn('size-2 shrink-0 rounded-full', DOT[workload.health])} />
        <span className="truncate">{workload.name}</span>
        <span className="shrink-0 rounded border px-1 text-[10px] uppercase text-muted-foreground">{workload.kind}</span>
        <span className="shrink-0 text-xs text-muted-foreground">({workload.pods.length})</span>
      </button>
      {workload.pods.length ? (
        <div className="flex flex-wrap gap-2">
          {workload.pods.map((pod) => (
            <PodCard key={pod.name} pod={pod} onOpen={() => open(`/pods/${pod.namespace}/${pod.name}`)} />
          ))}
        </div>
      ) : (
        <div className="w-52 rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">No pods</div>
      )}
    </div>
  )
}

export function ResourceDiagramPage() {
  const navigate = useNavigate()
  const [namespace, setNamespace] = useState('_all')
  const [query, setQuery] = useState('')
  const ns = namespace === '_all' ? undefined : namespace
  const refresh = { refreshInterval: 15000 }

  const pods = useResources('pods', ns, refresh)
  const replicaSets = useResources('replicasets', ns, refresh)
  const jobs = useResources('jobs', ns, refresh)
  const deployments = useResources('deployments', ns, refresh)
  const statefulSets = useResources('statefulsets', ns, refresh)
  const daemonSets = useResources('daemonsets', ns, refresh)
  const all = [pods, replicaSets, jobs, deployments, statefulSets, daemonSets]
  const loading = pods.isLoading
  const fetching = all.some((q) => q.isFetching)

  const diagram = useMemo(
    () =>
      buildDiagram({
        pods: (pods.data ?? []) as Pod[],
        replicaSets: replicaSets.data as K8sObject[] | undefined,
        jobs: jobs.data as K8sObject[] | undefined,
        deployments: deployments.data as K8sObject[] | undefined,
        statefulSets: statefulSets.data as K8sObject[] | undefined,
        daemonSets: daemonSets.data as K8sObject[] | undefined,
      }),
    [pods.data, replicaSets.data, jobs.data, deployments.data, statefulSets.data, daemonSets.data]
  )
  const shown = useMemo(() => filterDiagram(diagram, query), [diagram, query])
  const totals = useMemo(() => {
    const workloads = shown.reduce((n, s) => n + s.workloads.length, 0)
    const podCount = shown.reduce((n, s) => n + s.workloads.reduce((m, w) => m + w.pods.length, 0) + s.standalone.length, 0)
    return { namespaces: shown.length, workloads, pods: podCount }
  }, [shown])

  // Folding. 'auto' folds everything for big clusters; the user's own toggles
  // are kept as overrides of that default. A search always shows its matches.
  const [fold, setFold] = useState<'auto' | 'open' | 'closed'>('auto')
  const [toggled, setToggled] = useState<Set<string>>(new Set())
  const defaultOpen = fold === 'open' ? true : fold === 'closed' ? false : totals.pods <= AUTO_COLLAPSE_PODS
  const searching = query.trim() !== ''
  const isOpen = (name: string) => searching || defaultOpen !== toggled.has(name)
  const toggle = (name: string) =>
    setToggled((prev) => {
      const next = new Set(prev)
      if (!next.delete(name)) next.add(name)
      return next
    })
  const setAll = (mode: 'open' | 'closed') => {
    setFold(mode)
    setToggled(new Set())
  }

  // Pan and zoom.
  const [view, setView] = useState({ x: 24, y: 24, zoom: 1 })
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const suppressClick = useRef(false)
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    drag.current = { x: e.clientX, y: e.clientY, moved: false }
    suppressClick.current = false
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (!d.moved && Math.abs(dx) + Math.abs(dy) < 4) return
    if (!d.moved) e.currentTarget.setPointerCapture(e.pointerId)
    d.moved = true
    d.x = e.clientX
    d.y = e.clientY
    setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }))
  }
  const onPointerUp = () => {
    suppressClick.current = !!drag.current?.moved
    drag.current = null
  }
  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      const rect = e.currentTarget.getBoundingClientRect()
      const px = e.clientX - rect.left
      const py = e.clientY - rect.top
      setView((v) => {
        const zoom = clamp(v.zoom * Math.exp(-e.deltaY * 0.002))
        const k = zoom / v.zoom
        return { zoom, x: px - (px - v.x) * k, y: py - (py - v.y) * k }
      })
    } else {
      setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }))
    }
  }
  const zoomBy = (factor: number) => setView((v) => ({ ...v, zoom: clamp(v.zoom * factor) }))
  const open = (path: string) => {
    if (suppressClick.current) return
    navigate(path)
  }

  return (
    <div className="flex h-[calc(100vh-7rem)] min-h-[480px] flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-xl font-semibold">Resource Diagram</h1>
        <div className="relative w-full max-w-sm">
          <IconSearch className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input className="pl-8" placeholder="Search resources…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <NamespaceSelector selectedNamespace={namespace} handleNamespaceChange={setNamespace} showAll />
        <Button
          variant="outline"
          size="icon"
          aria-label="Refresh"
          title="Refresh"
          onClick={() => all.forEach((q) => void q.refetch())}
        >
          <IconRefresh className={cn('size-4', fetching && 'animate-spin')} />
        </Button>
        <Button variant="outline" size="sm" onClick={() => setAll('open')} disabled={searching}>
          Expand all
        </Button>
        <Button variant="outline" size="sm" onClick={() => setAll('closed')} disabled={searching}>
          Collapse all
        </Button>
        <div className="ml-auto flex gap-2 text-sm text-muted-foreground">
          <span className="rounded-full border px-2.5 py-0.5">{totals.namespaces} namespaces</span>
          <span className="rounded-full border px-2.5 py-0.5">{totals.workloads} workloads</span>
          <span className="rounded-full border px-2.5 py-0.5">{totals.pods} pods</span>
        </div>
      </div>

      <div
        className="relative flex-1 cursor-grab touch-none overflow-hidden rounded-lg border bg-[radial-gradient(circle,var(--color-border)_1px,transparent_1px)] [background-size:20px_20px] active:cursor-grabbing"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
        role="region"
        aria-label="Resource diagram canvas"
      >
        <div
          className="absolute left-0 top-0 origin-top-left"
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}
        >
          <div className="flex w-max max-w-[2400px] flex-wrap items-start gap-6">
            {shown.map((n) => {
              const open_ = isOpen(n.name)
              const Chevron = open_ ? IconChevronDown : IconChevronRight
              return (
                <section key={n.name} className={cn('max-w-[1150px] rounded-xl border-2 p-4', FRAME[n.health])}>
                  <div className={cn('flex items-center gap-1', open_ && 'mb-3')}>
                    <button
                      type="button"
                      className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                      aria-label={`${open_ ? 'Collapse' : 'Expand'} ${n.name}`}
                      aria-expanded={open_}
                      onClick={() => toggle(n.name)}
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <Chevron className="size-4" />
                    </button>
                    <button
                      type="button"
                      className="flex items-center gap-2 text-sm font-semibold hover:underline"
                      onClick={() => open(`/namespaces/${n.name}`)}
                    >
                      <span className={cn('size-2.5 rounded-full', DOT[n.health])} />
                      {n.name}
                      <span className="font-normal text-muted-foreground">({n.podCount})</span>
                    </button>
                  </div>
                  {open_ && (
                    <>
                      {n.standalone.length > 0 && (
                        <div className="mb-3 flex flex-wrap gap-2">
                          {n.standalone.map((pod) => (
                            <PodCard key={pod.name} pod={pod} onOpen={() => open(`/pods/${pod.namespace}/${pod.name}`)} />
                          ))}
                        </div>
                      )}
                      <div className="flex flex-wrap items-start gap-3">
                        {n.workloads.map((w) => (
                          <WorkloadBox key={`${w.kind}/${w.name}`} workload={w} open={open} />
                        ))}
                      </div>
                    </>
                  )}
                </section>
              )
            })}
          </div>
        </div>

        {(loading || shown.length === 0) && (
          <div className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
            {loading ? 'Loading…' : query ? 'No resources match your search.' : 'No pods found.'}
          </div>
        )}

        <div
          className="absolute bottom-3 left-3 flex flex-col overflow-hidden rounded-md border bg-background shadow"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <Button variant="ghost" size="icon" className="rounded-none" aria-label="Zoom in" onClick={() => zoomBy(1.2)}>
            <IconPlus className="size-4" />
          </Button>
          <Button variant="ghost" size="icon" className="rounded-none" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.2)}>
            <IconMinus className="size-4" />
          </Button>
          <Button variant="ghost" size="icon" className="rounded-none" aria-label="Reset view" onClick={() => setView({ x: 24, y: 24, zoom: 1 })}>
            <IconFocusCentered className="size-4" />
          </Button>
        </div>
        <div className="pointer-events-none absolute bottom-3 right-3 rounded-md border bg-background/90 px-2 py-1 font-mono text-xs text-muted-foreground">
          {Math.round(view.zoom * 100)}%
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-4 text-sm text-muted-foreground">
        {(['healthy', 'warning', 'error', 'idle'] as Health[]).map((h) => (
          <span key={h} className="flex items-center gap-1.5 capitalize">
            <span className={cn('size-2.5 rounded-full', DOT[h])} />
            {h === 'idle' ? 'Completed / empty' : h}
          </span>
        ))}
        <span className="ml-auto">Namespace → Workload → Pod · Drag to pan, ⌘/Ctrl + scroll to zoom</span>
      </div>
    </div>
  )
}
