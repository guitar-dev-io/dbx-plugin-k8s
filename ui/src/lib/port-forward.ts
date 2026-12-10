import { getDBXTransport } from '@/lib/dbx-transport'
import { listKubeContexts } from '@/lib/kube-contexts'

export type ForwardResource = 'pods' | 'services' | 'deployments'

/** A forward the user created. Kept after it stops so it can be restarted. */
export type SavedForward = {
  id: string
  resource: ForwardResource
  namespace: string
  name: string
  /** Port on the Pod/Service the user picked. */
  remote: number
  /** Last local port actually bound; reused on restart so URLs stay stable. */
  local: number
  sessionId?: string
  createdAt: string
  /** Restart this forward whenever the cluster connection opens (handled by the backend). */
  autoStart?: boolean
  /** Kubeconfig context the forward was created in. */
  context?: string
}

/** A running forward as reported by the backend (port-forward/list). */
export type LiveForward = {
  sessionId: string
  ready?: boolean
  closed?: boolean
  error?: string
  /** Tunnel dropped; the backend is re-establishing it on the same local port. */
  reconnecting?: boolean
  reconnects?: number
  lastError?: string
  ports?: Array<{ Local: number; Remote: number }>
  resource?: string
  namespace?: string
  name?: string
  pod?: string
  startedAt?: string
  /** Kubeconfig context the forward runs against. */
  context?: string
}

export type DeclaredPort = { port: number; name?: string }

const PREF_KEY = 'portForwards'
export const FORWARDS_CHANGED = 'k8s-port-forwards-changed'

const notify = () => window.dispatchEvent(new Event(FORWARDS_CHANGED))

function transport() {
  const value = getDBXTransport()
  if (!value) throw new Error('No Kubernetes connection is open.')
  return value
}

type PortSpec = { containerPort?: number; port?: number; name?: string; protocol?: string }
type Container = { ports?: PortSpec[] }
type ResourceLike = {
  spec?: {
    containers?: Container[]
    ports?: PortSpec[]
    template?: { spec?: { containers?: Container[] } }
  }
}

/** TCP ports a Pod, Service or Deployment declares, in declaration order. */
export function declaredPorts(resource: ForwardResource, object?: unknown): DeclaredPort[] {
  const spec = (object as ResourceLike | undefined)?.spec
  if (!spec) return []
  let raw: PortSpec[] = []
  if (resource === 'services') raw = spec.ports ?? []
  else {
    const containers = resource === 'pods' ? spec.containers : spec.template?.spec?.containers
    raw = (containers ?? []).flatMap((c) => c.ports ?? [])
  }
  const seen = new Set<number>()
  const out: DeclaredPort[] = []
  for (const p of raw) {
    const port = resource === 'services' ? p.port : p.containerPort
    if (!port || seen.has(port) || (p.protocol && p.protocol !== 'TCP')) continue
    seen.add(port)
    out.push({ port, name: p.name })
  }
  return out
}

/** Kubeconfig context the connection currently uses ('' when unknown). */
export async function currentKubeContext(): Promise<string> {
  try {
    return (await listKubeContexts())?.current || ''
  } catch {
    return ''
  }
}

/** Forwards of one context. Entries saved before contexts were tracked count as the current one. */
export const inContext = <T extends { context?: string }>(items: T[], context: string): T[] =>
  items.filter((item) => !item.context || item.context === context)

/** Every remembered forward of the connection, across all of its contexts. */
export async function loadSavedForwards(): Promise<SavedForward[]> {
  const result = await transport().rpc<{ values?: Record<string, string> }>('ui/preferences-get', {})
  let items: SavedForward[]
  try {
    const parsed = JSON.parse(result?.values?.[PREF_KEY] || '[]')
    items = Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
  if (!items.some((item) => !item.context)) return items
  // Forwards saved before contexts were tracked belong to the context in use now.
  const context = await currentKubeContext()
  if (!context) return items
  items = items.map((item) => (item.context ? item : { ...item, context }))
  await transport().rpc('ui/preferences-set', { key: PREF_KEY, value: JSON.stringify(items) }).catch(() => {})
  return items
}

async function storeSavedForwards(items: SavedForward[]) {
  await transport().rpc('ui/preferences-set', { key: PREF_KEY, value: JSON.stringify(items) })
  notify()
}

export async function listLiveForwards(): Promise<LiveForward[]> {
  const result = await transport().rpc<LiveForward[]>('port-forward/list', {})
  return Array.isArray(result) ? result : []
}

async function open(target: Omit<SavedForward, 'id' | 'local' | 'createdAt'>, local: number) {
  return transport().rpc<LiveForward>('port-forward/open', {
    resource: target.resource,
    namespace: target.namespace,
    name: target.name,
    ports: [`${local}:${target.remote}`],
  })
}

const sameTarget = (
  a: SavedForward,
  b: { resource: string; namespace: string; name: string; remote: number },
  context: string
) =>
  (a.context ?? context) === context &&
  a.resource === b.resource &&
  a.namespace === b.namespace &&
  a.name === b.name &&
  a.remote === b.remote

/**
 * Start (or restart) a forward. Tries the preferred local port first (the
 * saved one, or the same number as the remote port) and falls back to a free
 * port picked by the OS. The forward is remembered for the Port Forwards page.
 */
export async function startForward(target: {
  resource: ForwardResource
  namespace: string
  name: string
  remote: number
  local?: number
}): Promise<{ forward: SavedForward; live: LiveForward }> {
  const context = await currentKubeContext()
  const saved = await loadSavedForwards()
  const existing = saved.find((item) => sameTarget(item, target, context))
  const preferred = target.local ?? existing?.local ?? (target.remote >= 1024 ? target.remote : 0)
  let live: LiveForward
  try {
    live = await open(target, preferred)
  } catch (reason) {
    if (preferred === 0 || target.local !== undefined) throw reason
    live = await open(target, 0)
  }
  if (live.error) throw new Error(live.error)
  const bound = live.ports?.[0]?.Local ?? preferred
  const forward: SavedForward = {
    id:
      existing?.id ??
      `${context ? `${context}/` : ''}${target.resource}/${target.namespace}/${target.name}:${target.remote}`,
    resource: target.resource,
    namespace: target.namespace,
    name: target.name,
    remote: target.remote,
    local: bound,
    sessionId: live.sessionId,
    autoStart: existing?.autoStart,
    context: context || existing?.context,
    createdAt: existing?.createdAt ?? new Date().toISOString(),
  }
  const next = existing
    ? saved.map((item) => (item.id === existing.id ? forward : item))
    : [...saved, forward]
  await storeSavedForwards(next)
  return { forward, live }
}

export async function stopForward(sessionId?: string) {
  if (sessionId) await transport().rpc('port-forward/close', { sessionId }).catch(() => {})
  notify()
}

/** Turn "start automatically" on or off for one remembered forward. */
export async function setForwardAutoStart(id: string, autoStart: boolean) {
  const saved = await loadSavedForwards()
  await storeSavedForwards(saved.map((item) => (item.id === id ? { ...item, autoStart } : item)))
}

export async function removeForwards(ids: string[]) {
  const saved = await loadSavedForwards()
  const removing = saved.filter((item) => ids.includes(item.id))
  await Promise.all(removing.map((item) => stopForward(item.sessionId)))
  await storeSavedForwards(saved.filter((item) => !ids.includes(item.id)))
}

export const forwardUrl = (local: number) => `http://127.0.0.1:${local}`
