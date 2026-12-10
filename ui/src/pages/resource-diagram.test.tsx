import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'

import { ResourceDiagramPage } from './resource-diagram'

const data: Record<string, unknown[]> = {
  pods: [
    {
      metadata: { name: 'mongo-0', namespace: 'default', ownerReferences: [{ kind: 'StatefulSet', name: 'mongo', controller: true }] },
      spec: { containers: [{ name: 'db' }] },
      status: { phase: 'Running', containerStatuses: [{ name: 'db', ready: true, restartCount: 0, state: { running: {} } }] },
    },
  ],
  statefulsets: [{ metadata: { name: 'mongo', namespace: 'default' } }],
}

vi.mock('@/lib/api', () => ({
  useResources: (resource: string) => ({
    data: data[resource] ?? [],
    isLoading: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
}))
vi.mock('@/components/selector/namespace-selector', () => ({
  NamespaceSelector: () => <div>namespace selector</div>,
}))

describe('ResourceDiagramPage', () => {
  it('draws namespace, workload and pod, and opens the pod on click', () => {
    render(
      <MemoryRouter initialEntries={['/resource-diagram']}>
        <Routes>
          <Route path="/resource-diagram" element={<ResourceDiagramPage />} />
          <Route path="/pods/:namespace/:name" element={<div>pod page</div>} />
        </Routes>
      </MemoryRouter>
    )
    expect(screen.getByText('default')).toBeInTheDocument()
    expect(screen.getByText('mongo')).toBeInTheDocument()
    expect(screen.getByText('1 pods')).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('Search resources…'), { target: { value: 'zzz' } })
    expect(screen.getByText('No resources match your search.')).toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText('Search resources…'), { target: { value: '' } })

    fireEvent.click(screen.getByText('mongo-0'))
    expect(screen.getByText('pod page')).toBeInTheDocument()
  })

  it('folds namespaces of a large cluster and lets the user open them', () => {
    const original = data.pods
    data.pods = Array.from({ length: 250 }, (_, i) => ({
      metadata: { name: `web-${i}`, namespace: i < 125 ? 'alpha' : 'beta' },
      spec: { containers: [{ name: 'c' }] },
      status: { phase: 'Running', containerStatuses: [{ name: 'c', ready: true, restartCount: 0, state: { running: {} } }] },
    }))
    try {
      render(
        <MemoryRouter initialEntries={['/resource-diagram']}>
          <Routes>
            <Route path="/resource-diagram" element={<ResourceDiagramPage />} />
          </Routes>
        </MemoryRouter>
      )
      // Folded: namespace headers only, no pod cards rendered.
      expect(screen.getByText('alpha')).toBeInTheDocument()
      expect(screen.queryByText('web-0')).not.toBeInTheDocument()

      fireEvent.click(screen.getByLabelText('Expand alpha'))
      expect(screen.getByText('web-0')).toBeInTheDocument()
      expect(screen.queryByText('web-200')).not.toBeInTheDocument()

      fireEvent.click(screen.getByText('Collapse all'))
      expect(screen.queryByText('web-0')).not.toBeInTheDocument()

      // A search always reveals its matches.
      fireEvent.change(screen.getByPlaceholderText('Search resources…'), { target: { value: 'web-200' } })
      expect(screen.getByText('web-200')).toBeInTheDocument()
    } finally {
      data.pods = original
    }
  })
})
