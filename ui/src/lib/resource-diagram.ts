import type { Pod } from 'kubernetes-types/core/v1'

import { getPodStatus } from '@/lib/k8s'

export type Health = 'healthy' | 'warning' | 'error' | 'idle'

type Meta = {
  name?: string
  namespace?: string
  uid?: string
  ownerReferences?: Array<{ kind: string; name: string; uid?: string; controller?: boolean }>
}
export type K8sObject = { metadata?: Meta; spec?: { replicas?: number } }

export type DiagramPod = {
  name: string
  namespace: string
  health: Health
  ready: number
  total: number
  reason: string
  restarts: string
}

export type WorkloadKind = 'Deployment' | 'StatefulSet' | 'DaemonSet' | 'ReplicaSet' | 'Job' | 'CronJob'

export type DiagramWorkload = {
  kind: WorkloadKind
  name: string
  namespace: string
  health: Health
  pods: DiagramPod[]
}

export type DiagramNamespace = {
  name: string
  health: Health
  workloads: DiagramWorkload[]
  /** Pods without a controller. */
  standalone: DiagramPod[]
  podCount: number
}

export const KIND_ROUTE: Record<WorkloadKind, string> = {
  Deployment: 'deployments',
  StatefulSet: 'statefulsets',
  DaemonSet: 'daemonsets',
  ReplicaSet: 'replicasets',
  Job: 'jobs',
  CronJob: 'cronjobs',
}

const RANK: Record<Health, number> = { idle: 0, healthy: 1, warning: 2, error: 3 }
const worst = (items: Health[], fallback: Health = 'idle'): Health =>
  items.reduce<Health>((acc, h) => (RANK[h] > RANK[acc] ? h : acc), items.length ? 'healthy' : fallback)

const ERROR_REASONS = /CrashLoopBackOff|Error|ImagePullBackOff|ErrImagePull|Failed|OOMKilled|CreateContainerConfigError|InvalidImageName|Evicted/i

export function podHealth(pod: Pod): { health: Health; ready: number; total: number; reason: string; restarts: string } {
  const status = getPodStatus(pod)
  const { readyContainers: ready, totalContainers: total, reason } = status
  let health: Health
  if (ERROR_REASONS.test(reason)) health = 'error'
  else if (reason === 'Completed' || pod.status?.phase === 'Succeeded') health = 'idle'
  else if (pod.status?.phase === 'Running' && total > 0 && ready === total) health = 'healthy'
  else health = 'warning'
  return { health, ready, total, reason, restarts: status.restartString }
}

const controllerOf = (obj?: K8sObject) =>
  obj?.metadata?.ownerReferences?.find((ref) => ref.controller) ?? obj?.metadata?.ownerReferences?.[0]

const key = (namespace: string, kind: string, name: string) => `${namespace}/${kind}/${name}`

/**
 * Group pods into Namespace → Workload → Pod. ReplicaSets resolve to their
 * Deployment and Jobs to their CronJob. Deployments, StatefulSets and
 * DaemonSets without pods still appear (for example scaled to zero).
 */
export function buildDiagram(input: {
  pods: Pod[]
  replicaSets?: K8sObject[]
  jobs?: K8sObject[]
  deployments?: K8sObject[]
  statefulSets?: K8sObject[]
  daemonSets?: K8sObject[]
}): DiagramNamespace[] {
  const rsOwner = new Map<string, { kind: WorkloadKind; name: string }>()
  for (const rs of input.replicaSets ?? []) {
    const owner = controllerOf(rs)
    if (rs.metadata?.name && owner?.kind === 'Deployment') {
      rsOwner.set(`${rs.metadata.namespace}/${rs.metadata.name}`, { kind: 'Deployment', name: owner.name })
    }
  }
  const jobOwner = new Map<string, { kind: WorkloadKind; name: string }>()
  for (const job of input.jobs ?? []) {
    const owner = controllerOf(job)
    if (job.metadata?.name && owner?.kind === 'CronJob') {
      jobOwner.set(`${job.metadata.namespace}/${job.metadata.name}`, { kind: 'CronJob', name: owner.name })
    }
  }

  const namespaces = new Map<string, { workloads: Map<string, DiagramWorkload>; standalone: DiagramPod[] }>()
  const ns = (name: string) => {
    let entry = namespaces.get(name)
    if (!entry) namespaces.set(name, (entry = { workloads: new Map(), standalone: [] }))
    return entry
  }
  const workload = (namespace: string, kind: WorkloadKind, name: string) => {
    const bucket = ns(namespace).workloads
    const id = key(namespace, kind, name)
    let w = bucket.get(id)
    if (!w) bucket.set(id, (w = { kind, name, namespace, health: 'idle', pods: [] }))
    return w
  }

  for (const [kind, items] of [
    ['Deployment', input.deployments],
    ['StatefulSet', input.statefulSets],
    ['DaemonSet', input.daemonSets],
  ] as const) {
    for (const item of items ?? []) {
      if (item.metadata?.name) workload(item.metadata.namespace || 'default', kind, item.metadata.name)
    }
  }

  for (const pod of input.pods) {
    const name = pod.metadata?.name
    if (!name) continue
    const namespace = pod.metadata?.namespace || 'default'
    const info = podHealth(pod)
    const node: DiagramPod = { name, namespace, ...info }
    const owner = controllerOf(pod as K8sObject)
    if (!owner) {
      ns(namespace).standalone.push(node)
      continue
    }
    let kind = owner.kind as WorkloadKind
    let ownerName = owner.name
    if (kind === 'ReplicaSet') {
      const parent = rsOwner.get(`${namespace}/${owner.name}`)
      if (parent) ({ kind, name: ownerName } = parent)
    } else if (kind === 'Job') {
      const parent = jobOwner.get(`${namespace}/${owner.name}`)
      if (parent) ({ kind, name: ownerName } = parent)
    }
    if (!(kind in KIND_ROUTE)) {
      ns(namespace).standalone.push(node)
      continue
    }
    workload(namespace, kind, ownerName).pods.push(node)
  }

  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)
  return [...namespaces.entries()]
    .map(([name, entry]) => {
      const workloads = [...entry.workloads.values()]
        .map((w) => ({ ...w, pods: w.pods.sort(byName), health: worst(w.pods.map((p) => p.health)) }))
        .sort(byName)
      const standalone = entry.standalone.sort(byName)
      const all = [...workloads.flatMap((w) => w.pods), ...standalone]
      return {
        name,
        workloads,
        standalone,
        podCount: all.length,
        health: worst(all.map((p) => p.health)),
      }
    })
    .sort(byName)
}

/** Keep only what matches the search, keeping parents of matches. */
export function filterDiagram(namespaces: DiagramNamespace[], query: string): DiagramNamespace[] {
  const q = query.trim().toLowerCase()
  if (!q) return namespaces
  const hit = (s: string) => s.toLowerCase().includes(q)
  return namespaces.flatMap((n) => {
    if (hit(n.name)) return [n]
    const workloads = n.workloads.flatMap((w) => {
      if (hit(w.name)) return [w]
      const pods = w.pods.filter((p) => hit(p.name))
      return pods.length ? [{ ...w, pods }] : []
    })
    const standalone = n.standalone.filter((p) => hit(p.name))
    return workloads.length || standalone.length ? [{ ...n, workloads, standalone }] : []
  })
}
