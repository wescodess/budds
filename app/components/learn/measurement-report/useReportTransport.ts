import { api } from '#convex/api'
import { LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION, LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import { ReportViewerChanged, type ReportTransport } from './model'

function command<Args, Result>(mutation: { mutate: (args: Args) => Promise<Result | undefined>, error: { value: Error | null | undefined } }, confirm: () => string | null) {
  return async (args: Args): Promise<Result> => {
    const viewer = confirm()
    if (!viewer) throw new ReportViewerChanged()
    const result = await mutation.mutate(args)
    if (confirm() !== viewer) throw new ReportViewerChanged()
    if (result === undefined) throw mutation.error.value ?? new Error('Report request failed')
    return result
  }
}

export function useReportTransport(confirm: () => string | null): ReportTransport {
  const version = LEARN_V2_MEASUREMENT_REPORT_VERSION
  const manifest = command(useConvexMutation(api.learnV2MeasurementReports.readReportManifest), confirm)
  const cells = command(useConvexMutation(api.learnV2MeasurementReports.readReportCells), confirm)
  const request = command(useConvexMutation(api.learnV2MeasurementReports.requestReport), confirm)
  const download = command(useConvexMutation(api.learnV2MeasurementReports.downloadReportPage), confirm)
  return {
    readManifest: (reportRunId, exactRun) => manifest({ version, reportRunId, ...(exactRun ? { exactRun } : {}) }),
    readCells: (reportRunId, cursor) => cells({ version, reportRunId, cursor }),
    request: args => request({ version: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION, ...args }),
    download: (reportRunId, cursor) => download({ version, reportRunId, cursor }),
  }
}
