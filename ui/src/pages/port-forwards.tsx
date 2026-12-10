import { useCallback, useEffect, useState } from 'react'
import { IconCopy, IconPlayerStop, IconPlugConnected } from '@tabler/icons-react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'

import { getDBXTransport } from '@/lib/dbx-transport'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { RefreshButton } from '@/components/refresh-button'

export type PortForward = {
  sessionId: string
  ready?: boolean
  closed?: boolean
  error?: string
  ports?: Array<{ Local: number; Remote: number }>
  resource?: string
  namespace?: string
  name?: string
  pod?: string
  startedAt?: string
}

const POLL_MS = 3000

function statusOf(forward: PortForward) {
  if (forward.error) return { label: 'Error', variant: 'destructive' as const }
  if (forward.closed) return { label: 'Stopped', variant: 'secondary' as const }
  if (forward.ready) return { label: 'Active', variant: 'default' as const }
  return { label: 'Connecting', variant: 'outline' as const }
}

function since(value?: string) {
  if (!value) return '—'
  const started = new Date(value)
  if (Number.isNaN(started.getTime()) || started.getFullYear() < 2000) return '—'
  const minutes = Math.floor((Date.now() - started.getTime()) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h ${minutes % 60}m ago` : `${Math.floor(hours / 24)}d ago`
}

function resourcePath(forward: PortForward) {
  if (!forward.resource || !forward.name) return null
  const resource = forward.resource.endsWith('s') ? forward.resource : `${forward.resource}s`
  return `/${resource}/${forward.namespace}/${forward.name}`
}

export function PortForwardsPage() {
  const [items, setItems] = useState<PortForward[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [stopping, setStopping] = useState<string | null>(null)

  const load = useCallback(async () => {
    const transport = getDBXTransport()
    if (!transport) {
      setError('No Kubernetes connection is open.')
      setLoading(false)
      return
    }
    try {
      const result = await transport.rpc<PortForward[]>('port-forward/list', {})
      setItems(Array.isArray(result) ? result : [])
      setError('')
    } catch (reason) {
      setError(String(reason))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
    const timer = setInterval(() => void load(), POLL_MS)
    return () => clearInterval(timer)
  }, [load])

  const stop = async (sessionId: string) => {
    const transport = getDBXTransport()
    if (!transport) return
    setStopping(sessionId)
    try {
      await transport.rpc('port-forward/close', { sessionId })
      setItems((old) => old.filter((item) => item.sessionId !== sessionId))
      toast.success('Port forward stopped')
    } catch (reason) {
      toast.error(String(reason))
    } finally {
      setStopping(null)
      void load()
    }
  }

  const stopAll = async () => {
    for (const item of items.filter((i) => !i.closed)) await stop(item.sessionId)
  }

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      toast.success(`Copied ${url}`)
    } catch {
      toast.error('Could not copy to clipboard')
    }
  }

  const active = items.filter((item) => !item.closed && !item.error).length

  return (
    <div className="flex flex-col gap-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Port Forwards</h1>
          <p className="text-sm text-muted-foreground">
            {active} active · Forwards listen on 127.0.0.1 and keep running until you stop them.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <RefreshButton onClick={() => void load()} />
          <Button
            variant="destructive"
            size="sm"
            disabled={!active || stopping !== null}
            onClick={() => void stopAll()}
          >
            <IconPlayerStop className="size-4" />
            Stop all
          </Button>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {!loading && items.length === 0 && !error ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed p-10 text-center text-muted-foreground">
          <IconPlugConnected className="size-8" />
          <p className="font-medium text-foreground">No port forwards running</p>
          <p className="text-sm">
            Start one from the Port forward button on a Pod, Service or Deployment detail page.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Target</TableHead>
                <TableHead>Namespace</TableHead>
                <TableHead>Local → Remote</TableHead>
                <TableHead>Pod</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Started</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => {
                const status = statusOf(item)
                const path = resourcePath(item)
                const target = item.name ? `${item.resource ?? 'pods'}/${item.name}` : item.sessionId.slice(0, 8)
                return (
                  <TableRow key={item.sessionId}>
                    <TableCell className="font-medium">
                      {path ? (
                        <Link className="text-primary hover:underline" to={path}>
                          {target}
                        </Link>
                      ) : (
                        target
                      )}
                    </TableCell>
                    <TableCell>{item.namespace || '—'}</TableCell>
                    <TableCell className="font-mono text-sm">
                      {item.ports?.length
                        ? item.ports.map((port) => {
                            const url = `http://127.0.0.1:${port.Local}`
                            return (
                              <div key={`${port.Local}:${port.Remote}`} className="flex items-center gap-1">
                                <span>127.0.0.1:{port.Local} → {port.Remote}</span>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="size-6"
                                  aria-label={`Copy ${url}`}
                                  onClick={() => void copy(url)}
                                >
                                  <IconCopy className="size-3.5" />
                                </Button>
                              </div>
                            )
                          })
                        : '—'}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{item.pod || '—'}</TableCell>
                    <TableCell>
                      <Badge variant={status.variant} title={item.error}>
                        {status.label}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{since(item.startedAt)}</TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={stopping === item.sessionId}
                        onClick={() => void stop(item.sessionId)}
                      >
                        <IconPlayerStop className="size-4" />
                        {item.closed || item.error ? 'Remove' : 'Stop'}
                      </Button>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  )
}
