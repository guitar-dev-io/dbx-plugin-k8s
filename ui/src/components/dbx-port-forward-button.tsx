import { useState } from 'react'
import { Cable } from 'lucide-react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'

import {
  declaredPorts,
  forwardUrl,
  startForward,
  type ForwardResource,
} from '@/lib/port-forward'
import { Button } from './ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './ui/dialog'
import { Input } from './ui/input'
import { Label } from './ui/label'

type Props = {
  resource: ForwardResource
  namespace: string
  name: string
  /** The Pod, Service or Deployment object, used to offer its declared ports. */
  object?: unknown
}

export function DBXPortForwardButton({ resource, namespace, name, object }: Props) {
  const ports = declaredPorts(resource, object)
  const [open, setOpen] = useState(false)
  const [remote, setRemote] = useState('')
  const [local, setLocal] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ local: number; remote: number } | null>(null)

  const openDialog = () => {
    setRemote(String(ports[0]?.port ?? ''))
    setLocal('')
    setError('')
    setResult(null)
    setOpen(true)
  }

  const start = async () => {
    const remotePort = Number(remote)
    const localPort = local.trim() === '' ? undefined : Number(local)
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
      setError('Enter the port to forward (1–65535).')
      return
    }
    if (localPort !== undefined && (!Number.isInteger(localPort) || localPort < 0 || localPort > 65535)) {
      setError('Local port must be 0–65535, or leave it empty to choose automatically.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const { forward } = await startForward({ resource, namespace, name, remote: remotePort, local: localPort })
      setResult({ local: forward.local, remote: remotePort })
      toast.success(`Forwarding ${forwardUrl(forward.local)} → ${name}:${remotePort}`)
    } catch (reason) {
      setError(String(reason instanceof Error ? reason.message : reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button variant="outline" size="sm" onClick={openDialog}>
        <Cable className="size-4" />
        Port forward
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Port forward</DialogTitle>
            <DialogDescription>
              {namespace}/{name} · Listens on 127.0.0.1. Forwards keep running until you stop them.
            </DialogDescription>
          </DialogHeader>

          {ports.length > 0 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Declared ports">
              {ports.map((p) => (
                <Button
                  key={p.port}
                  type="button"
                  size="sm"
                  variant={String(p.port) === remote ? 'default' : 'outline'}
                  disabled={busy || !!result}
                  onClick={() => setRemote(String(p.port))}
                >
                  {p.port}
                  {p.name && <span className="text-xs opacity-70">{p.name}</span>}
                </Button>
              ))}
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <Label className="flex flex-col items-start gap-1.5">
              Remote port
              <Input
                inputMode="numeric"
                value={remote}
                placeholder={ports.length ? undefined : 'e.g. 8080'}
                disabled={busy || !!result}
                onChange={(e) => setRemote(e.target.value)}
              />
            </Label>
            <Label className="flex flex-col items-start gap-1.5">
              Local port
              <Input
                inputMode="numeric"
                value={local}
                placeholder="Same as remote"
                disabled={busy || !!result}
                onChange={(e) => setLocal(e.target.value)}
              />
            </Label>
          </div>

          {result && (
            <p className="font-mono text-sm">
              127.0.0.1:{result.local} → {result.remote}
            </p>
          )}
          {busy && <p role="status">Connecting…</p>}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          <DialogFooter>
            {result ? (
              <>
                <Button variant="outline" asChild>
                  <Link to="/port-forwards" onClick={() => setOpen(false)}>
                    Manage forwards
                  </Link>
                </Button>
                <Button onClick={() => setOpen(false)}>Done</Button>
              </>
            ) : (
              <Button disabled={busy || !remote} onClick={() => void start()}>
                Start forwarding
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
