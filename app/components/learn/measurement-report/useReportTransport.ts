import { api } from '#convex/api'
import { LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION, LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import type { ReportTransport } from './model'

export function useReportTransport(): ReportTransport {
  const client = useConvex()
  const version = LEARN_V2_MEASUREMENT_REPORT_VERSION
  const reports = api.learnV2MeasurementReports
  return {
    readManifest: (reportRunId, exactRun) => client.mutation(reports.readReportManifest, { version, reportRunId, ...(exactRun ? { exactRun } : {}) }),
    readCells: (reportRunId, cursor) => client.mutation(reports.readReportCells, { version, reportRunId, cursor }),
    request: args => client.mutation(reports.requestReport, { version: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION, ...args }),
    download: (reportRunId, cursor) => client.mutation(reports.downloadReportPage, { version, reportRunId, cursor }),
  }
}
