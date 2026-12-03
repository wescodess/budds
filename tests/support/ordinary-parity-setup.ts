import { relative } from 'node:path'
import type { TestProject } from 'vitest/node'
import { assertExecutedParityCases, ORDINARY_PARITY_DEV, ORDINARY_PARITY_RECORD_MODE, type ParityEvidence } from './ordinary-parity-contract'
import { ordinaryParitySuites, ordinaryRegistrationSuite, pinnedParityObservations, verifyPinnedParityObservations } from './ordinary-parity-inventory'

export default function setup(project: TestProject) {
  return () => {
    const root = project.config.root
    const modules = project.vitest.state.getTestModules()
    const results = new Map(modules.map(module => [
      relative(root, module.moduleId),
      Object.assign({}, ...[...module.children.allTests('passed')].map(test =>
        (test.meta() as { ordinaryParityCases?: ParityEvidence }).ordinaryParityCases)),
    ]))
    try {
      if (process.env[ORDINARY_PARITY_RECORD_MODE] === ORDINARY_PARITY_DEV) {
        verifyPinnedParityObservations(pinnedParityObservations, Object.assign({}, ...results.values()))
        return
      }
      if (project.config.testNamePattern) return
      if (results.has(ordinaryRegistrationSuite)) {
        const missing = [...ordinaryParitySuites.keys()].filter(file => !results.has(file))
        if (missing.length) throw new Error(`Missing executable parity suites: ${missing.join(', ')}`)
      }
      const selected = [...ordinaryParitySuites].filter(([file]) => results.has(file))
      const expected = selected.flatMap(([file, required]) => required.map(id => `${file} ${id}`))
      const passed = selected.flatMap(([file]) => Object.keys(results.get(file)!).map(id => `${file} ${id}`))
      assertExecutedParityCases(expected, passed)
    } catch (error) {
      process.exitCode = 1
      throw error
    }
  }
}
