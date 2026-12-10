import type { Pod } from 'kubernetes-types/core/v1'
import { describe, expect, it } from 'vitest'

import { buildDiagram, filterDiagram, podHealth } from './resource-diagram'

const owner = (kind: string, name: string) => [{ kind, name, controller: true, apiVersion: 'v1', uid: name }]

function pod(name: string, namespace: string, opts: { owner?: [string, string]; phase?: string; ready?: boolean; waiting?: string } = {}): Pod {
  const { phase = 'Running', ready = true, waiting } = opts
  return {
    metadata: { name, namespace, ownerReferences: opts.owner ? owner(...opts.owner) : undefined },
    spec: { containers: [{ name: 'app' }] },
    status: {
      phase,
      containerStatuses: [
        {
          name: 'app',
          ready,
          restartCount: 0,
          image: 'x',
          imageID: 'x',
          state: waiting ? { waiting: { reason: waiting } } : { running: {} },
        },
      ],
    },
  } as Pod
}

describe('podHealth', () => {
  it('classifies running, pending, crashing and completed pods', () => {
    expect(podHealth(pod('a', 'd')).health).toBe('healthy')
    expect(podHealth(pod('b', 'd', { phase: 'Pending', ready: false })).health).toBe('warning')
    expect(podHealth(pod('c', 'd', { ready: false, waiting: 'CrashLoopBackOff' })).health).toBe('error')
    expect(podHealth(pod('e', 'd', { phase: 'Succeeded', ready: false })).health).toBe('idle')
  })
})

describe('buildDiagram', () => {
  const diagram = buildDiagram({
    pods: [
      pod('web-6d4f-abc', 'default', { owner: ['ReplicaSet', 'web-6d4f'] }),
      pod('web-6d4f-def', 'default', { owner: ['ReplicaSet', 'web-6d4f'], ready: false, waiting: 'CrashLoopBackOff' }),
      pod('mongo-0', 'default', { owner: ['StatefulSet', 'mongo'] }),
      pod('debug', 'default'),
      pod('backup-123-xyz', 'ops', { owner: ['Job', 'backup-123'], phase: 'Succeeded', ready: false }),
    ],
    replicaSets: [{ metadata: { name: 'web-6d4f', namespace: 'default', ownerReferences: owner('Deployment', 'web') } }],
    jobs: [{ metadata: { name: 'backup-123', namespace: 'ops', ownerReferences: owner('CronJob', 'backup') } }],
    deployments: [
      { metadata: { name: 'web', namespace: 'default' } },
      { metadata: { name: 'idle', namespace: 'default' } },
    ],
  })

  it('groups pods under namespaces and resolves ReplicaSets and Jobs to their parents', () => {
    expect(diagram.map((n) => n.name)).toEqual(['default', 'ops'])
    const def = diagram[0]
    expect(def.workloads.map((w) => `${w.kind}/${w.name}`)).toEqual(['Deployment/idle', 'StatefulSet/mongo', 'Deployment/web'])
    expect(def.workloads.find((w) => w.name === 'web')!.pods.map((p) => p.name)).toEqual(['web-6d4f-abc', 'web-6d4f-def'])
    expect(def.standalone.map((p) => p.name)).toEqual(['debug'])
    expect(diagram[1].workloads[0]).toMatchObject({ kind: 'CronJob', name: 'backup' })
  })

  it('rolls up the worst health and keeps empty workloads', () => {
    const def = diagram[0]
    expect(def.workloads.find((w) => w.name === 'web')!.health).toBe('error')
    expect(def.workloads.find((w) => w.name === 'idle')!).toMatchObject({ health: 'idle', pods: [] })
    expect(def.health).toBe('error')
    expect(def.podCount).toBe(4)
  })

  it('filters by pod, workload or namespace name', () => {
    expect(filterDiagram(diagram, 'mongo')[0].workloads.map((w) => w.name)).toEqual(['mongo'])
    expect(filterDiagram(diagram, '6d4f-def')[0].workloads[0].pods.map((p) => p.name)).toEqual(['web-6d4f-def'])
    expect(filterDiagram(diagram, 'ops').map((n) => n.name)).toEqual(['ops'])
    expect(filterDiagram(diagram, 'nothing-matches')).toEqual([])
  })
})
