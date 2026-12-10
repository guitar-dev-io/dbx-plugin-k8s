import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Cable } from 'lucide-react'
import { getDBXTransport } from '@/lib/dbx-transport'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogHeader, DialogFooter } from './ui/dialog'
type Frame = {sessionId: string; ready?: boolean; closed?: boolean; error?: string; ports?: Array<{Local:number; Remote:number}>}
export function DBXPortForwardButton({resource, namespace, name}: {resource:'pods'|'services'|'deployments'; namespace:string; name:string}) {
  const [open,setOpen] = useState(false), [local,setLocal] = useState('0'), [remote,setRemote] = useState('8080')
  const [frame,setFrame] = useState<Frame | null>(null), [error,setError] = useState(''), [busy,setBusy] = useState(false)
  // stop.current ends the forward; detach.current only stops polling it.
  const stop = useRef<(() => void) | null>(null)
  const detach = useRef<(() => void) | null>(null)
  useEffect(() => () => detach.current?.(), [])
  const close = () => {stop.current?.(); stop.current = null; detach.current = null; setFrame(null); setBusy(false)}
  const hide = () => {
    // A running forward keeps going after the dialog closes; manage it from Port Forwards.
    if (frame?.ready && !frame.closed && !frame.error) {detach.current?.(); stop.current = null; detach.current = null; setFrame(null); setBusy(false)}
    else close()
  }
  const start = async () => {
    const transport = getDBXTransport(); if (!transport) return
    if (!/^\d+$/.test(local) || !/^\d+$/.test(remote) || +local > 65535 || +remote < 1 || +remote > 65535) {setError('Enter valid ports. Use 0 as the local port to pick one automatically.');return}
    close(); setError(''); setBusy(true)
    let active = true, sessionId = '', closed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {active = false; clearTimeout(timer); if (sessionId && !closed) {closed = true; void transport.rpc('port-forward/close',{sessionId}).catch(() => {})}}
    stop.current = cleanup
    detach.current = () => {active = false; clearTimeout(timer)}
    try {
      const opened = await transport.rpc<Frame>('port-forward/open',{resource,namespace,name,ports:[`${local}:${remote}`]})
      sessionId = opened.sessionId
      if (!active) {cleanup();return}
      if (!sessionId) throw new Error('Port forward did not return a session ID')
      const poll = async (next?: Frame) => {
        try {
          const value = next || await transport.rpc<Frame>('session/read',{sessionId})
          if (!active) return
          setFrame(value); setBusy(!value.ready)
          if (value.error || value.closed) throw new Error(value.error || 'Port forward ended')
          timer = setTimeout(() => {void poll()}, 1000)
        } catch (reason) {if (active) {setError(String(reason));setBusy(false)} cleanup()}
      }
      await poll(opened)
    } catch (reason) {if (active) {setError(String(reason));setBusy(false)} cleanup()}
  }
  return <><Button variant="outline" size="sm" onClick={() => setOpen(true)}><Cable className="size-4"/>Port forward</Button>
    <Dialog open={open} onOpenChange={value => {setOpen(value); if (!value) hide()}}><DialogContent className="sm:max-w-md"><DialogHeader><DialogTitle>Port forward</DialogTitle><DialogDescription>{namespace}/{name} · Listens on 127.0.0.1 only. Once connected, closing this panel keeps the forward running.</DialogDescription></DialogHeader>
      <div className="grid grid-cols-2 gap-4"><Label>Local port<Input inputMode="numeric" value={local} disabled={!!frame} onChange={e => setLocal(e.target.value)}/></Label><Label>Remote port<Input inputMode="numeric" value={remote} disabled={!!frame} onChange={e => setRemote(e.target.value)}/></Label></div>
      {frame?.ports?.map(port => <p key={port.Local} className="font-mono text-sm">127.0.0.1:{port.Local} → {port.Remote}</p>)}
      {frame?.ready && <p className="text-sm text-muted-foreground">Manage running forwards on the <Link className="text-primary underline" to="/port-forwards" onClick={() => {setOpen(false); hide()}}>Port Forwards</Link> page.</p>}
      {busy && <p role="status">Connecting…</p>}{error && <p role="alert" className="text-destructive text-sm">{error}</p>}
      <DialogFooter>{frame ? <Button variant="destructive" onClick={close}>Stop forwarding</Button> : <Button disabled={busy} onClick={() => {void start()}}>Start forwarding</Button>}</DialogFooter>
    </DialogContent></Dialog></>
}
