import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { declaredPorts, type SavedForward } from '@/lib/port-forward'
import { buildRows, PortForwardsPage } from './port-forwards'

const saved = (over: Partial<SavedForward> = {}): SavedForward => ({
  id: 'services/default/web:80',
  resource: 'services',
  namespace: 'default',
  name: 'web',
  remote: 80,
  local: 8081,
  sessionId: 's1',
  createdAt: '2026-12-10T00:00:00Z',
  ...over,
})

function installBridge(invoke: (method: string, params: Record<string, unknown>) => Promise<unknown>) {
  ;(globalThis as unknown as { dbxPlugin?: unknown }).dbxPlugin = {
    invoke: vi.fn(invoke),
    context: { connectionId: 'c1' },
  }
}

afterEach(() => {
  delete (globalThis as unknown as { dbxPlugin?: unknown }).dbxPlugin
})

describe('declaredPorts', () => {
  it('reads TCP service ports', () => {
    expect(
      declaredPorts('services', { spec: { ports: [{ port: 80, name: 'http' }, { port: 53, protocol: 'UDP' }] } })
    ).toEqual([{ port: 80, name: 'http' }])
  })
  it('reads container ports for pods and deployments without duplicates', () => {
    const containers = [
      { ports: [{ containerPort: 27017 }] },
      { ports: [{ containerPort: 27017 }, { containerPort: 9216, name: 'metrics' }] },
    ]
    expect(declaredPorts('pods', { spec: { containers } }).map((p) => p.port)).toEqual([27017, 9216])
    expect(declaredPorts('deployments', { spec: { template: { spec: { containers } } } }).map((p) => p.port)).toEqual([
      27017, 9216,
    ])
  })
  it('returns nothing when no ports are declared', () => {
    expect(declaredPorts('pods', { spec: { containers: [{}] } })).toEqual([])
  })
})

describe('buildRows', () => {
  it('marks remembered forwards without a live session as stopped', () => {
    const rows = buildRows([saved()], [])
    expect(rows).toHaveLength(1)
    expect(rows[0].state).toBe('stopped')
    expect(rows[0].local).toBe(8081)
  })
  it('joins live sessions by id and keeps unknown live ones', () => {
    const rows = buildRows(
      [saved()],
      [
        { sessionId: 's1', ready: true, ports: [{ Local: 8081, Remote: 8080 }] },
        { sessionId: 's2', ready: true, resource: 'pods', namespace: 'db', name: 'mongo-0', ports: [{ Local: 27017, Remote: 27017 }] },
      ]
    )
    expect(rows.map((r) => [r.name, r.state])).toEqual([
      ['web', 'active'],
      ['mongo-0', 'active'],
    ])
    expect(rows[0].remote).toBe(80)
  })
})

describe('buildRows after a restart', () => {
  it('re-attaches an auto-started forward that got a new session id', () => {
    const rows = buildRows(
      [saved({ sessionId: 'gone', autoStart: true })],
      [{ sessionId: 'fresh', ready: true, resource: 'services', namespace: 'default', name: 'web', ports: [{ Local: 8081, Remote: 8080 }] }]
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].state).toBe('active')
    expect(rows[0].live?.sessionId).toBe('fresh')
  })
})

describe('PortForwardsPage', () => {
  it('shows a stopped forward and restarts it with play', async () => {
    let store = JSON.stringify([saved({ sessionId: 'old' })])
    const live: Array<Record<string, unknown>> = []
    installBridge(async (method, params) => {
      if (method === 'ui/preferences-get') return { values: { portForwards: store } }
      if (method === 'ui/preferences-set') {
        store = String(params.value)
        return { values: {} }
      }
      if (method === 'port-forward/list') return live
      if (method === 'port-forward/open') {
        const session = { sessionId: 'new', ready: true, ports: [{ Local: 8081, Remote: 8080 }] }
        live.push(session)
        return session
      }
      return {}
    })
    render(
      <MemoryRouter>
        <PortForwardsPage />
      </MemoryRouter>
    )
    expect(await screen.findByText('web')).toBeInTheDocument()
    expect(screen.getByText('Stopped 1')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => expect(screen.getByText('Active 1')).toBeInTheDocument())
    expect(JSON.parse(store)[0].sessionId).toBe('new')
  })

  it('saves the auto-start choice for a forward', async () => {
    let store = JSON.stringify([saved({ sessionId: undefined })])
    installBridge(async (method, params) => {
      if (method === 'ui/preferences-get') return { values: { portForwards: store } }
      if (method === 'ui/preferences-set') {
        store = String(params.value)
        return { values: {} }
      }
      if (method === 'port-forward/list') return []
      return {}
    })
    render(
      <MemoryRouter>
        <PortForwardsPage />
      </MemoryRouter>
    )
    const toggle = await screen.findByRole('switch', { name: 'Auto-start web' })
    expect(toggle).not.toBeChecked()
    fireEvent.click(toggle)
    await waitFor(() => expect(JSON.parse(store)[0].autoStart).toBe(true))
  })

  it('lists only the current cluster and counts forwards running in others', async () => {
    const store = JSON.stringify([
      saved({ id: 'a', name: 'mongo-a', context: 'ctx-a', sessionId: undefined }),
      saved({ id: 'b', name: 'mongo-b', context: 'ctx-b', sessionId: 'sb' }),
    ])
    installBridge(async (method) => {
      if (method === 'kube/contexts') return { current: 'ctx-a', contexts: [] }
      if (method === 'ui/preferences-get') return { values: { portForwards: store } }
      if (method === 'port-forward/list')
        return [{ sessionId: 'sb', ready: true, context: 'ctx-b', resource: 'pods', namespace: 'default', name: 'mongo-b' }]
      return {}
    })
    render(
      <MemoryRouter>
        <PortForwardsPage />
      </MemoryRouter>
    )
    expect(await screen.findByText('mongo-a')).toBeInTheDocument()
    expect(screen.queryByText('mongo-b')).not.toBeInTheDocument()
    expect(screen.getByText(/1 more forward is running in other clusters/)).toBeInTheDocument()
  })

  it('assigns forwards saved before contexts existed to the current cluster', async () => {
    let store = JSON.stringify([saved({ sessionId: undefined })])
    installBridge(async (method, params) => {
      if (method === 'kube/contexts') return { current: 'ctx-a', contexts: [] }
      if (method === 'ui/preferences-get') return { values: { portForwards: store } }
      if (method === 'ui/preferences-set') {
        store = String(params.value)
        return { values: {} }
      }
      if (method === 'port-forward/list') return []
      return {}
    })
    render(
      <MemoryRouter>
        <PortForwardsPage />
      </MemoryRouter>
    )
    expect(await screen.findByText('web')).toBeInTheDocument()
    await waitFor(() => expect(JSON.parse(store)[0].context).toBe('ctx-a'))
  })
})
