import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { useTranslation } from 'react-i18next'

export type MonitoringErrorKind =
  | 'not-configured'
  | 'connection'
  | 'metrics'
  | 'unknown'

export function getMonitoringErrorKind(error: unknown): MonitoringErrorKind {
  const message = error instanceof Error ? error.message : String(error ?? '')
  if (message.includes('prometheus_not_configured')) return 'not-configured'
  if (message.includes('prometheus_unreachable')) return 'connection'
  if (message.includes('prometheus_metrics_missing')) return 'metrics'
  return 'unknown'
}

export function MonitoringStatusNotice({
  error,
  connectionUnavailable = false,
}: {
  error?: unknown
  connectionUnavailable?: boolean
}) {
  const { t } = useTranslation()
  if (!error && !connectionUnavailable) return null

  // Prometheus is optional: when it simply is not set up, show a quiet hint
  // instead of an error.
  const kind = error ? getMonitoringErrorKind(error) : 'not-configured'
  if (kind === 'unknown') return null
  if (kind === 'not-configured' || (connectionUnavailable && !error)) {
    return (
      <p className="mb-4 text-sm text-muted-foreground">
        History charts are off. Add a Prometheus URL to this connection in DBX
        to see CPU, memory and network history.
      </p>
    )
  }

  return (
    <Alert variant="destructive" className="mb-4">
      <AlertTitle>
        {t(
          kind === 'connection'
            ? 'monitoring.prometheusConnectionTitle'
            : 'monitoring.prometheusMetricsTitle'
        )}
      </AlertTitle>
      <AlertDescription>
        {t(
          kind === 'connection'
            ? 'monitoring.prometheusConnectionDescription'
            : 'monitoring.prometheusMetricsDescription'
        )}
      </AlertDescription>
    </Alert>
  )
}
