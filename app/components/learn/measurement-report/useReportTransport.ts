import { api } from '#convex/api'
import { LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION, LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import type { ReportTransport } from './model'

function command<Args, Result>(mutation: { mutate: (args: Args) => Promise<Result | undefined>, error: { value: Error | null | undefined } }) {
  return async (args: Args): Promise<Result> => {
    const result = await mutation.mutate(args)
    if (result === undefined) throw mutation.error.value ?? new Error('Report request failed')
    return result
  }
}

export function useReportTransport(): ReportTransport {
  const version = LEARN_V2_MEASUREMENT_REPORT_VERSION
  const manifest = command(useConvexMutation(api.learnV2MeasurementReports.readReportManifest))
  const cells = command(useConvexMutation(api.learnV2MeasurementReports.readReportCells))
  const request = command(useConvexMutation(api.learnV2MeasurementReports.requestReport))
  const download = command(useConvexMutation(api.learnV2MeasurementReports.downloadReportPage))
  return {
    readManifest: (reportRunId, exactRun) => manifest({ version, reportRunId, ...(exactRun ? { exactRun } : {}) }),
    readCells: (reportRunId, cursor) => cells({ version, reportRunId, cursor }),
    request: args => request({ version: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION, ...args }),
    download: (reportRunId, cursor) => download({ version, reportRunId, cursor }),
  }
}
