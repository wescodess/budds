import { expect, TestRunner } from 'vitest'
import { ORDINARY_PARITY_DEV, ORDINARY_PARITY_RECORD_MODE, type ParityEvidence } from './ordinary-parity-contract'

export const recordingOrdinaryParity = process.env[ORDINARY_PARITY_RECORD_MODE] === ORDINARY_PARITY_DEV

export function recordOrdinaryParityCase(id: string, observation: unknown = true) {
  const test = TestRunner.getCurrentTest()
  if (!test) throw new Error(`No running test for parity case ${id}`)
  const meta = test.meta as { ordinaryParityCases?: ParityEvidence }
  const cases = meta.ordinaryParityCases ??= {}
  cases[id] = observation
}

export function expectWorkerParity(id: string, measured: unknown, golden: unknown, idlePilot = false) {
  if (!recordingOrdinaryParity) expect(measured, id).toEqual(golden)
  recordOrdinaryParityCase(`${idlePilot ? 'worker-idle' : 'worker'}:${id}`, recordingOrdinaryParity ? measured : true)
}
