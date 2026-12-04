import { z } from 'zod'
import {
  LEARN_V2_REPORT_STARTING_BANDS, learnPublishedMeasurementReportCellsSchema, learnPublishedReportMetricSchema,
} from '#shared/learn-v2-measurement-report'
import { learnMeasurementHorizonSchema } from '#shared/learn-v2-measurement'
import { LEARN_MEASUREMENT_STORAGE_LIMITS } from '#shared/learn-v2-measurement-storage-manifest'

const metric = learnPublishedReportMetricSchema.shape
const cellsPerPage = (z.toJSONSchema(learnPublishedMeasurementReportCellsSchema.shape.cells, { unrepresentable: 'any', io: 'input' }) as { maxItems: number }).maxItems
const cellsPerGroup = LEARN_V2_REPORT_STARTING_BANDS.length * metric.weighting.options.length
const groupsPerEpisode = metric.metric.options.length * (learnMeasurementHorizonSchema.options.length + 1)

export const REPORT_PAGE_LIMIT = Math.ceil(LEARN_MEASUREMENT_STORAGE_LIMITS.maxReportEpisodes * groupsPerEpisode * cellsPerGroup / cellsPerPage)
