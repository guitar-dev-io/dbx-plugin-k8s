import { useEffect, useState } from 'react'
import { IconServer } from '@tabler/icons-react'
import { toast } from 'sonner'

import {
  listKubeContexts,
  shortContextName,
  switchKubeContext,
  type ContextList,
} from '@/lib/kube-contexts'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

/**
 * Header picker for the kubeconfig context (e.g. several EKS clusters in one
 * kubeconfig). Hidden unless the connection's kubeconfig has more than one.
 */
export function ContextSwitcher() {
  const [state, setState] = useState<ContextList>({ current: '', contexts: [] })
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    listKubeContexts()
      .then((result) => {
        if (alive) setState({ current: result.current, contexts: result.contexts ?? [] })
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  if (state.contexts.length < 2) return null

  const switchTo = async (name: string) => {
    if (name === state.current) return
    setBusy(true)
    try {
      await switchKubeContext(name)
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : String(reason))
      setBusy(false)
    }
  }

  return (
    <Select value={state.current} onValueChange={(value) => void switchTo(value)} disabled={busy}>
      <SelectTrigger size="sm" className="h-7 max-w-56 gap-1.5 text-xs" aria-label="Kubernetes context" title={state.current}>
        <IconServer className="h-4 w-4 shrink-0 text-muted-foreground" />
        <SelectValue placeholder="Context">{shortContextName(state.current)}</SelectValue>
      </SelectTrigger>
      <SelectContent align="end">
        {state.contexts.map((context) => (
          <SelectItem key={context.name} value={context.name} title={context.name}>
            {shortContextName(context.name)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
