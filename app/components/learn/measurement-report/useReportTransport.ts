import { api } from '#convex/api'
import { LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION, LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import type { ReportTransport } from './model'

export function useReportTransport(): ReportTransport {
  const client = useConvex()
  const version = LEARN_V2_MEASUREMENT_REPORT_VERSION
  const reports = api.learnV2MeasurementReports
  return {
    view: refresh => client.mutation(reports.readReportView, { version, ...(refresh ? { refresh } : {}) }),
    readCells: (reportRunId, cursor) => client.mutation(reports.readReportCells, { version, reportRunId, cursor }),
    request: args => client.mutation(reports.requestReport, { version: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION, ...args }),
    download: (reportRunId, cursor) => client.mutation(reports.downloadReportPage, { version, reportRunId, cursor }),
  }
}
