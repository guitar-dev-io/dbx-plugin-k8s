import { useEffect, useState } from 'react'
import { IconArrowsLeftRight } from '@tabler/icons-react'
import { Link } from 'react-router-dom'

import { FORWARDS_CHANGED, listLiveForwards } from '@/lib/port-forward'

/** Header shortcut to the Port Forwards page with the number of active forwards. */
export function PortForwardsBadge() {
  const [active, setActive] = useState(0)
  useEffect(() => {
    let alive = true
    const load = () =>
      listLiveForwards()
        .then((items) => {
          if (alive) setActive(items.filter((f) => f.ready && !f.closed && !f.error).length)
        })
        .catch(() => {})
    void load()
    const timer = setInterval(load, 5000)
    window.addEventListener(FORWARDS_CHANGED, load)
    return () => {
      alive = false
      clearInterval(timer)
      window.removeEventListener(FORWARDS_CHANGED, load)
    }
  }, [])
  return (
    <Link
      to="/port-forwards"
      title={`${active} active port forward${active === 1 ? '' : 's'}`}
      aria-label="Port forwards"
      className="relative flex items-center justify-center rounded-sm p-1 text-muted-foreground transition-colors hover:text-foreground"
    >
      <IconArrowsLeftRight className="h-5 w-5" />
      {active > 0 && (
        <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-green-600 px-1 text-center text-[10px] font-semibold leading-4 text-white">
          {active}
        </span>
      )}
    </Link>
  )
}
