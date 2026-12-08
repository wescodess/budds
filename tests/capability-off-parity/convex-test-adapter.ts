import { AsyncLocalStorage } from 'node:async_hooks'
import { Buffer } from 'node:buffer'
import { convexToJson, jsonToConvex, type JSONValue, type Value } from 'convex/values'
import type { TestConvex } from 'convex-test'
import type schema from '../../convex/schema'
import { isLearnMeasurementCollection } from '../../shared/learn-v2-measurement-storage-manifest'
import { PHASE_E_PLANE_TABLES } from './inert'
import type { OutboundRequest } from './model'

export type Backend = TestConvex<typeof schema>
type Target = { componentPath: string, udfPath: string }
type Row = Record<string, Value>
type Database = {
  _documents: Record<string, Row>
  _storage: Record<string, Blob>
  _nextQueryId: number
  _nextDocId: number
  _lastCreationTime: number
  _writes: Row[]
  _validate: (table: string, row: Row) => void
}
type Internals = {
  components: Record<string, { db: Database }>
  transactionManager: { _lastCommitTs: bigint }
  parityTargets: Map<string, Target>
}
export type ReadTrace = { component: string, source: string, range: boolean, documents: number, bytes: number }
export type Trace = { reads: ReadTrace[], outbound: OutboundRequest[], writes: number, scheduled: number, entered: Set<string>, unsupported: string[] }
const active = new AsyncLocalStorage<Trace>()

export function currentTrace() {
  return active.getStore()
}

export function enter(id: string) {
  currentTrace()?.entered.add(id)
}

export function markHandler(value: object, id: string) {
  return new Proxy(value, {
    get(target, property, receiver) {
      const attribute: unknown = Reflect.get(target, property, receiver)
      if (property !== '_handler' || typeof attribute !== 'function') return attribute
      return (...args: unknown[]) => {
        enter(id)
        return Reflect.apply(attribute, target, args)
      }
    },
  })
}

type ReadSource = { type: string, tableName?: string, indexName?: string }

function readSource(source: ReadSource) {
  switch (source.type) {
    case 'FullTableScan': return `${source.tableName}.by_creation_time`
    case 'IndexRange':
    case 'Search': return source.indexName!
    default: throw new Error(`Unsupported Convex read source ${source.type}`)
  }
}

type Observer = {
  read: (component: string, source: string, isRange?: boolean) => ReadTrace | undefined
  document: (range: ReadTrace | undefined, bytes: number) => void
  write: () => void
  unsupported: (operation: string) => void
  schedule: () => void
}

function observeInternals(backend: Backend): Internals {
  const adapter = Reflect.get(backend, 'parityInternals')
  if (typeof adapter !== 'function') throw new Error('Missing convex-test parity instrumentation')
  const observer: Observer = {
    read(component, source, isRange = true) {
      const range = { component, source, range: isRange, documents: 0, bytes: 0 }
      const trace = currentTrace()
      if (!trace) return
      trace.reads.push(range)
      return range
    },
    document(range, bytes) {
      if (!currentTrace() || !range) return
      range.documents++
      range.bytes += bytes
    },
    write() {
      const trace = currentTrace()
      if (trace) trace.writes++
    },
    unsupported(operation) {
      currentTrace()?.unsupported.push(operation)
      if (currentTrace()) throw new Error(`Unsupported parity read accounting: ${operation}`)
    },
    schedule() {
      const trace = currentTrace()
      if (trace) trace.scheduled++
    },
  }
  return adapter({ ...observer, readSource }) as Internals
}

export function instrumentConvexTest(source: string) {
  // These anchors belong to the pinned convex-test implementation. A dependency
  // upgrade must preserve the accounting and restore hooks before it can run.
  const edit = (anchor: string, replacement: string) => {
    if (source.split(anchor).length !== 2) throw new Error(`convex-test parity hook changed: ${anchor}`)
    source = source.replace(anchor, () => replacement)
  }
  const observer = 'getConvexGlobal().parityObserver'
  const ranges = 'getConvexGlobal().parityRanges'
  edit('const queryId = db.startQuery(query);\n                return JSON.stringify({ queryId });', `
                const range = ${observer}?.read(getCurrentComponentPath(), ${observer}.readSource(query.source));
                const queryId = db.startQuery(query);
                if (range) ${ranges}.set(db._componentPath + ":" + queryId, range);
                return JSON.stringify({ queryId });`)
  edit('case "1.0/queryCleanup": {', `case "1.0/queryCleanup": {
                ${ranges}.delete(db._componentPath + ":" + args.queryId);`)
  edit('case "1.0/get": {\n                const { table, id } = args;', `case "1.0/get": {
                const { table, id } = args;
                const range = ${observer}?.read(getCurrentComponentPath(), (table ?? tableNameFromId(id)) + ".by_id");`)
  edit('const doc = getAndTrack(table, id);\n                return JSON.stringify(convexToJson(doc));', `
                const doc = getAndTrack(table, id);
                if (doc) ${observer}?.document(range, getDocumentSize(doc));
                return JSON.stringify(convexToJson(doc));`)
  edit('tracker?.trackRead(getDocumentSize(value));', `
                    tracker?.trackRead(getDocumentSize(value));
                    ${observer}?.document(${ranges}.get(db._componentPath + ":" + args.queryId), getDocumentSize(value));`)
  edit('const { page, isDone, continueCursor, splitCursor, pageStatus } = db.paginate({', `
                const range = ${observer}?.read(getCurrentComponentPath(), ${observer}.readSource(query.source));
                const { page, isDone, continueCursor, splitCursor, pageStatus } = db.paginate({`)
  edit('tracker.trackRead(getDocumentSize(doc));', `
                        tracker.trackRead(getDocumentSize(doc));
                        ${observer}?.document(range, getDocumentSize(doc));`)
  edit('function getAndTrack(table, id) {', `function getAndTrack(table, id) {
            if (op !== "1.0/get") {
                const doc = db.get(table, id);
                const range = ${observer}?.read(getCurrentComponentPath(), (table ?? tableNameFromId(id)) + ".read_for_write", false);
                if (doc) ${observer}?.document(range, getDocumentSize(doc));
            }`)
  edit('    _addWrite(id, newValue) {', `    _addWrite(id, newValue, committed = false) {
        if (this._writes.length && !committed) ${observer}?.write();`)
  edit('this._addWrite(_id, write);', 'this._addWrite(_id, write, true);')
  edit('const componentPath = getCurrentComponentPath();\n                // Capture', `
                const componentPath = getCurrentComponentPath();
                getConvexGlobal().parityTargets.set(componentPath + ":" + jobId, functionPath);
                ${observer}?.schedule();
                if (${observer}) return JSON.stringify(convexToJson(jobId));
                // Capture`)
  for (const operation of ['1.0/actions/vectorSearch', '1.0/count']) {
    edit(`case "${operation}": {`, `case "${operation}": {
                ${observer}?.unsupported("${operation}");`)
  }
  edit('case "1.0/storageGetUrl": {\n                const { storageId } = args;\n                const metadata = db.get("_storage", storageId);', `case "1.0/storageGetUrl": {
                const { storageId } = args;
                const metadata = db.get("_storage", storageId);
                const range = ${observer}?.read(getCurrentComponentPath(), "_storage.by_id");
                if (metadata) ${observer}?.document(range, getDocumentSize(metadata));`)
  edit('return db.getFile(storageId);', `const metadata = db.get("_storage", storageId);
                const range = ${observer}?.read(getCurrentComponentPath(), "_storage.by_id");
                if (metadata) ${observer}?.document(range, getDocumentSize(metadata));
                return db.getFile(storageId);`)
  edit('scheduler: new Scheduler(),', `scheduler: new Scheduler(),
        parityTargets: new Map(),
        parityRanges: new Map(),`)
  edit('        ...wrapInContext(withAuth()),', `        ...wrapInContext(withAuth()),
        parityInternals(observer) {
            convexGlobal.parityObserver = observer;
            return convexGlobal;
        },`)
  return source
}

type Partition = {
  tables: Record<string, Record<string, JSONValue>>
  storage: Record<string, { body: string, contentType: string }>
  nextDocId: number
  nextQueryId: number
  lastCreationTime: number
}
export type Snapshot = {
  components: Record<string, Partition>
  commitTime: string
  scheduledTargets: Record<string, Target>
}

function tableOf(id: string) {
  const table = /^\d+([^\d].*)$/.exec(id)?.[1]
  if (!table) throw new Error(`Unexpected convex-test document id: ${id}`)
  return table
}

export function backendState(backend: Backend) {
  const engine = observeInternals(backend)

  async function snapshot(): Promise<Snapshot> {
    const components = await Promise.all(Object.entries(engine.components).map(async ([path, { db }]) => {
      if (!Array.isArray(db._writes) || db._writes.length !== 0 || !Number.isSafeInteger(db._nextDocId)) {
        throw new Error('convex-test snapshot requires a quiescent database')
      }
      const tables: Partition['tables'] = {}
      for (const [id, document] of Object.entries(db._documents)) {
        const table = tableOf(id)
        if (!Object.hasOwn(tables, table)) tables[table] = {}
        tables[table]![id] = convexToJson(document)
      }
      const storage = Object.fromEntries(await Promise.all(Object.entries(db._storage).map(async ([id, blob]) =>
        [id, { body: Buffer.from(await blob.arrayBuffer()).toString('base64'), contentType: blob.type }] as const)))
      return [path, { tables, storage, nextDocId: db._nextDocId, nextQueryId: db._nextQueryId, lastCreationTime: db._lastCreationTime }] as const
    }))
    const partitions = Object.fromEntries(components)
    const targets = Object.fromEntries([...engine.parityTargets].filter(([key]) => {
      const split = key.lastIndexOf(':')
      return Object.hasOwn(partitions[key.slice(0, split)]?.tables._scheduled_functions ?? {}, key.slice(split + 1))
    }))
    return { components: partitions, commitTime: engine.transactionManager._lastCommitTs.toString(), scheduledTargets: targets }
  }

  function restore(saved: Snapshot) {
    if (engine.parityTargets.size || engine.transactionManager._lastCommitTs !== 0n ||
      Object.values(engine.components).some(({ db }) => db._nextDocId !== 10000 || db._nextQueryId !== 1
        || db._writes.length || Object.keys(db._documents).length || Object.keys(db._storage).length)) {
      throw new Error('Restore requires a pristine backend; setup handlers run only on the base')
    }
    for (const [path, partition] of Object.entries(saved.components)) {
      const db = engine.components[path]?.db
      if (!db) throw new Error(`Snapshot component is missing from the registration: ${path}`)
      for (const [table, rows] of Object.entries(partition.tables)) {
        for (const [id, value] of Object.entries(rows)) {
          const document = jsonToConvex(value) as Row
          if (tableOf(id) !== table || document._id !== id) throw new Error(`Invalid snapshot row: ${table}/${id}`)
          const { _id, _creationTime, ...fields } = document
          db._validate(table, fields)
          db._documents[id] = document
        }
      }
      db._storage = Object.fromEntries(Object.entries(partition.storage).map(([id, blob]) =>
        [id, new Blob([Uint8Array.from(Buffer.from(blob.body, 'base64'))], { type: blob.contentType })]))
      db._nextDocId = partition.nextDocId
      db._nextQueryId = partition.nextQueryId
      db._lastCreationTime = partition.lastCreationTime
    }
    engine.transactionManager._lastCommitTs = BigInt(saved.commitTime)
    engine.parityTargets = new Map(Object.entries(saved.scheduledTargets))
  }
  return { snapshot, restore }
}

export async function observe<T>(run: () => Promise<T>) {
  const trace: Trace = { reads: [], outbound: [], writes: 0, scheduled: 0, entered: new Set(), unsupported: [] }
  const result = await active.run(trace, run)
  if (trace.unsupported.length) throw new Error(`Unsupported parity observation: ${trace.unsupported.join(', ')}`)
  return { result, trace }
}

const measurementPurposes = new Set(['measurement_cold', 'measurement_delayed', 'retained_transfer', 'calibration'])
const extraMeasurementTables = new Set(['learnMeasurementDueWorkCursors', 'learnMeasurementReportAccessAudits'])
const personalExportPolicyVersion = 'learn-v2.personal-export.v1'

function isOrdinaryPersonalExportExposure(row: JSONValue): boolean {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false
  const record = row as Record<string, JSONValue>
  return record.policyVersion === personalExportPolicyVersion
    && record.provenanceVersion === personalExportPolicyVersion
    && record.status === 'granted'
    && record.purpose === 'imported'
    && record.assessmentOpportunityId === undefined
    && record.assignmentId === undefined
    && record.caseId === undefined
    && record.practiceHelp === undefined
}

export function assertOrdinaryState(initial: Snapshot) {
  const tables = initial.components['']?.tables ?? {}
  for (const [table, rows] of Object.entries(tables)) {
    const entries = Object.values(rows)
    if ((isLearnMeasurementCollection(table) || extraMeasurementTables.has(table) || PHASE_E_PLANE_TABLES.has(table)) && entries.length) {
      const allowed = table === 'learnAssessmentExposures' && entries.every(isOrdinaryPersonalExportExposure)
      if (!allowed) {
        throw new Error(`Ordinary fixtures cannot start with stored measurement work in ${table}`)
      }
    }
    for (const row of entries) {
      const { assessmentPurpose, purpose } = row as { assessmentPurpose?: string, purpose?: { kind?: string } | string }
      const kind = typeof purpose === 'string' ? purpose : purpose?.kind
      if (measurementPurposes.has(assessmentPurpose ?? '') || measurementPurposes.has(kind ?? '')) {
        throw new Error(`Ordinary fixtures cannot start with a measurement purpose in ${table}`)
      }
    }
  }
}
