import { useState } from 'react'
import type { Pod } from 'kubernetes-types/core/v1'
import { Cable, FileText, TerminalSquare } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'

import { useTerminal } from '@/contexts/terminal-context'
import {
  declaredPorts,
  forwardUrl,
  startForward,
  type ForwardResource,
} from '@/lib/port-forward'
import { Button } from './ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'

type ObjectLike = { metadata?: { name?: string; namespace?: string } }

/**
 * One-click port forward for a table row. One declared port starts right
 * away; several show a short menu; none open the detail page's dialog.
 */
export function QuickPortForward({
  resource,
  object,
}: {
  resource: ForwardResource
  object: ObjectLike
}) {
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const name = object.metadata?.name ?? ''
  const namespace = object.metadata?.namespace ?? 'default'
  const ports = declaredPorts(resource, object)

  const forward = async (remote: number) => {
    setBusy(true)
    try {
      const { forward } = await startForward({ resource, namespace, name, remote })
      const url = forwardUrl(forward.local)
      toast.success(`Forwarding ${url} → ${name}:${remote}`, {
        action: {
          label: 'Copy URL',
          onClick: () => void navigator.clipboard.writeText(url).catch(() => {}),
        },
      })
    } catch (reason) {
      toast.error(`Port forward failed: ${reason instanceof Error ? reason.message : String(reason)}`)
    } finally {
      setBusy(false)
    }
  }

  const label = 'Port forward'
  if (ports.length === 0) {
    return (
      <Button
        variant="ghost"
        size="icon"
        className="size-7"
        title={`${label} (no declared ports – open details)`}
        aria-label={label}
        onClick={() => navigate(`/${resource}/${namespace}/${name}`)}
      >
        <Cable className="size-4" />
      </Button>
    )
  }
  if (ports.length === 1) {
    return (
      <Button
        variant="ghost"
        size="icon"
        className="size-7"
        title={`${label} ${ports[0].port}`}
        aria-label={`${label} ${ports[0].port}`}
        disabled={busy}
        onClick={() => void forward(ports[0].port)}
      >
        <Cable className="size-4" />
      </Button>
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-7" title={label} aria-label={label} disabled={busy}>
          <Cable className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Forward port</DropdownMenuLabel>
        {ports.map((p) => (
          <DropdownMenuItem key={p.port} onSelect={() => void forward(p.port)}>
            <span className="font-mono">{p.port}</span>
            {p.name && <span className="text-muted-foreground">{p.name}</span>}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Logs, Shell and Port forward buttons for a Pod row. */
export function PodQuickActions({ pod }: { pod: Pod }) {
  const navigate = useNavigate()
  const { openSession } = useTerminal()
  const name = pod.metadata?.name ?? ''
  const namespace = pod.metadata?.namespace ?? 'default'
  const running = pod.status?.phase === 'Running'

  return (
    <div className="flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
      <Button
        variant="ghost"
        size="icon"
        className="size-7"
        title="Logs"
        aria-label={`Logs for ${name}`}
        onClick={() => navigate(`/pods/${namespace}/${name}?tab=logs`)}
      >
        <FileText className="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="size-7"
        title={running ? 'Shell' : 'Shell (Pod is not running)'}
        aria-label={`Shell for ${name}`}
        disabled={!running}
        onClick={() =>
          openSession({
            type: 'pod',
            namespace,
            podName: name,
            containers: pod.spec?.containers,
            initContainers: pod.spec?.initContainers,
            title: name,
            subtitle: namespace,
            entry: 'resource-action',
          })
        }
      >
        <TerminalSquare className="size-4" />
      </Button>
      {running && <QuickPortForward resource="pods" object={pod} />}
    </div>
  )
}
