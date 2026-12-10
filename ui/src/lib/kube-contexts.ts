import { getDBXTransport } from '@/lib/dbx-transport'

export type KubeContext = {
  name: string
  cluster?: string
  user?: string
  namespace?: string
  /** API server URL. */
  server?: string
  /** Credentials come from an executable plugin (EKS, GKE, ...). */
  exec?: boolean
}
export type ContextList = { current: string; contexts: KubeContext[] }

function transport() {
  const value = getDBXTransport()
  if (!value) throw new Error('No Kubernetes connection is open.')
  return value
}

export const listKubeContexts = () => transport().rpc<ContextList>('kube/contexts')

/** Rebuilds the connection against another kubeconfig context and remembers it. */
export async function switchKubeContext(name: string) {
  await transport().rpc('kube/switch-context', { context: name })
  // Every cached list, watch and open page belongs to the old cluster.
  window.location.reload()
}

/** Short label for a context: EKS ARNs are shown as their cluster name. */
export function shortContextName(name: string): string {
  const eks = /^arn:aws[a-z-]*:eks:[^:]+:\d+:cluster\/(.+)$/.exec(name)
  return eks ? eks[1] : name
}
