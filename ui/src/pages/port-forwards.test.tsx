import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { PortForwardsPage } from './port-forwards'

function installBridge(invoke: ReturnType<typeof vi.fn>) {
  ;(globalThis as unknown as { dbxPlugin?: unknown }).dbxPlugin = {
    invoke,
    context: { connectionId: 'c1' },
  }
}

describe('PortForwardsPage', () => {
  afterEach(() => {
    delete (globalThis as unknown as { dbxPlugin?: unknown }).dbxPlugin
  })

  it('lists running forwards and stops one', async () => {
    const forwards = [
      {
        sessionId: 's1',
        ready: true,
        ports: [{ Local: 54321, Remote: 8080 }],
        resource: 'services',
        namespace: 'default',
        name: 'web',
        pod: 'web-abc',
        startedAt: new Date().toISOString(),
      },
    ]
    const invoke = vi.fn(async (method: string) => {
      if (method === 'port-forward/list') return forwards
      if (method === 'port-forward/close') {
        forwards.length = 0
        return { closed: true }
      }
      return {}
    })
    installBridge(invoke)
    render(
      <MemoryRouter>
        <PortForwardsPage />
      </MemoryRouter>
    )
    expect(await screen.findByText('services/web')).toBeInTheDocument()
    expect(screen.getByText('127.0.0.1:54321 → 8080')).toBeInTheDocument()
    expect(screen.getByText('Active')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /^Stop$/ }))
    await waitFor(() =>
      expect(
        invoke.mock.calls.some(
          ([method, params]) =>
            method === 'port-forward/close' &&
            (params as { sessionId?: string }).sessionId === 's1'
        )
      ).toBe(true)
    )
    expect(await screen.findByText('No port forwards running')).toBeInTheDocument()
  })
})
