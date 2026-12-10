import { useEffect, useMemo, useState } from 'react'
import { IconCheck, IconRefresh, IconSearch } from '@tabler/icons-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  listKubeContexts,
  switchKubeContext,
  type ContextList,
  type KubeContext,
} from '@/lib/kube-contexts'

/** Pick which kubeconfig context (cluster) this connection talks to. */
export function ClustersPage() {
  const [data, setData] = useState<ContextList>({ current: '', contexts: [] })
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [switching, setSwitching] = useState('')
  const [error, setError] = useState('')

  const load = () => {
    setLoading(true)
    listKubeContexts()
      .then((result) => {
        setData({ current: result.current, contexts: result.contexts ?? [] })
        setError('')
      })
      .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)))
      .finally(() => setLoading(false))
  }
  useEffect(load, [])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return data.contexts
    return data.contexts.filter((c: KubeContext) =>
      [c.name, c.cluster, c.server, c.user].some((value) => value?.toLowerCase().includes(q))
    )
  }, [data.contexts, query])

  const connect = async (name: string) => {
    setSwitching(name)
    try {
      await switchKubeContext(name)
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason))
      setSwitching('')
    }
  }

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Select a Cluster</h1>
          <p className="text-sm text-muted-foreground">Choose a kubeconfig context to connect</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <IconSearch className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              className="w-72 pl-8"
              placeholder="Search contexts or servers..."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <Button variant="outline" onClick={load} disabled={loading}>
            <IconRefresh className="mr-2 h-4 w-4" />
            Refresh
          </Button>
        </div>
      </div>

      {error && <div className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{error}</div>}

      {!error && !loading && data.contexts.length === 0 && (
        <p className="text-sm text-muted-foreground">
          This connection has no kubeconfig contexts. Use a Kubeconfig connection to switch between clusters.
        </p>
      )}

      <div className="divide-y rounded-lg border">
        {shown.map((context: KubeContext) => {
          const active = context.name === data.current
          return (
            <div key={context.name} className="flex items-center gap-3 p-4">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate font-medium" title={context.name}>
                    {context.name}
                  </span>
                  {active && <Badge>current</Badge>}
                </div>
                {context.server && (
                  <div className="truncate text-xs text-muted-foreground" title={context.server}>
                    {context.server}
                  </div>
                )}
              </div>
              <span className="hidden text-sm text-muted-foreground sm:inline">{context.namespace || 'default'}</span>
              {context.exec && <Badge variant="outline">exec</Badge>}
              <Button disabled={active || !!switching} onClick={() => void connect(context.name)}>
                {active ? <IconCheck className="h-4 w-4" /> : switching === context.name ? 'Connecting…' : 'Connect'}
              </Button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
