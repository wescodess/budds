import { createHash } from 'node:crypto'
import { convexToJson, type Value } from 'convex/values'
import type { TestConvex } from 'convex-test'
import { expect } from 'vitest'
import schema from '../../convex/schema'
import goldens from '../fixtures/learn-v2-pilot-cost/dev-640baa23-effects.json'
import reviewedChanges from '../fixtures/learn-v2-pilot-cost/ordinary-parity-reviewed-changes.json'
import { recordingOrdinaryParity, recordOrdinaryParityCase } from './ordinary-parity-case'

type Row = { _id: string, _creationTime: number } & Record<string, Value>
type State = Map<string, Record<string, Value>>
type Backend = Pick<TestConvex<typeof schema>, 'run'>
const maximumRows = 256
const tables = Object.keys(schema.tables).sort() as Array<keyof typeof schema.tables>

function stableJson(value: Value): string {
  return JSON.stringify(convexToJson(value), (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item)
}

export async function captureOrdinaryState(t: Backend): Promise<State> {
  const rows = await t.run(async ctx => {
    const pages = await Promise.all([
      ...tables.map(table => ctx.db.query(table).take(maximumRows + 1)),
      ctx.db.system.query('_scheduled_functions').take(maximumRows + 1),
      ctx.db.system.query('_storage').take(maximumRows + 1),
    ])
    const rows: Array<[string, Record<string, Value>]> = []
    for (const page of pages) {
      if (page.length > maximumRows) throw new Error('Parity fixture state exceeds the table snapshot limit')
      for (const { _id, _creationTime, ...fields } of page as Row[]) rows.push([_id, fields])
    }
    return rows
  })
  return new Map(rows)
}

export function ordinaryEffects(before: State, after: State) {
  const documents: Value[] = [], scheduled: Value[] = []
  for (const id of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const old = before.get(id), current = after.get(id)
    const entries = id.endsWith('_scheduled_functions') ? scheduled : documents
    if (!old || !current) {
      entries.push([id, old ? ['deleted', old] : ['inserted', current!]])
      continue
    }
    const fields = [...new Set([...Object.keys(old), ...Object.keys(current)])].sort()
    const patch = fields.flatMap(field => {
      const previous = Object.hasOwn(old, field) ? [old[field]!] : []
      const next = Object.hasOwn(current, field) ? [current[field]!] : []
      return stableJson(previous) === stableJson(next) ? [] : [[field, previous, next]]
    })
    if (patch.length) entries.push([id, 'updated', patch])
  }
  return { documents, scheduled }
}

export function verifyPilotArchiveReceipt(before: State, after: State): State {
  const receipts = [...after].filter(([id, row]) => !before.has(id) && id.endsWith('learnAssessmentExposures')
    && row.policyVersion === 'learn-v2.personal-export.v1' && row.provenanceVersion === row.policyVersion
    && row.status === 'granted' && row.assessmentOpportunityId === undefined)
  expect(receipts).toHaveLength(1)
  const [id, { archiveExcludedFolderDigest, archivePilotPartition, ...ordinaryFields }] = receipts[0]!
  expect(archivePilotPartition).toBe(true)
  if (archiveExcludedFolderDigest !== undefined) expect(archiveExcludedFolderDigest).toMatch(/^sha256:[a-f0-9]{64}$/u)
  return new Map(after).set(id, ordinaryFields)
}

export function expectOrdinaryEffects(id: string, before: State, after: State) {
  const effects = ordinaryEffects(before, after)
  const observation = effects.documents.length || effects.scheduled.length
    ? Object.fromEntries(Object.entries(effects).map(([key, value]) => [key, createHash('sha256').update(stableJson(value)).digest('hex')]))
    : null
  if (recordingOrdinaryParity) recordOrdinaryParityCase(`effects:${id}`, observation)
  else {
    const reviewed = (reviewedChanges.effects as Record<string, { reason: string, expected: typeof observation }>)[id]
    if (reviewed) {
      expect(reviewed.reason.trim(), `Reviewed change reason for ${id}`).not.toBe('')
      expect(observation, `Persisted fields and scheduled jobs for ${id}`).toEqual(reviewed.expected)
    }
    else {
      const expected = (goldens as Record<string, typeof observation>)[id]
      expect(observation, `Persisted fields and scheduled jobs for ${id}`).toEqual(expected)
    }
    recordOrdinaryParityCase(`effects:${id}`)
  }
}
