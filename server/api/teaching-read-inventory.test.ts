import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { expect, test } from 'vitest'
import inventory from '../../tests/fixtures/learn-v2-read-inventory.json'
import { learnArtifactIdentityAdmissionArgsSchema } from '../../shared/learn-v2-artifact-lineage'
import { LEARN_SEPARATION_ARTIFACT_SURFACES, LEARN_SEPARATION_SURFACES, LEARN_SEPARATION_TEACHING_OPERATIONS,
  isCoveredSeparationOperation, separationSurfaceDisposition } from '../../convex/lib/learnV2SeparationSurfaces'

const convexRoot = fileURLToPath(new URL('../../convex/', import.meta.url))
function convexSources() {
  return readdirSync(convexRoot).filter(name => name.endsWith('.ts') && !name.endsWith('.test.ts') && name !== 'schema.ts')
    .map(file => ts.createSourceFile(file, readFileSync(`${convexRoot}/${file}`, 'utf8'), ts.ScriptTarget.Latest, true))
}

test('each public Convex query has an explicit C4 read audit entry', () => {
  const queries: string[] = []
  for (const source of convexSources()) {
    for (const statement of source.statements) {
      if (!ts.isVariableStatement(statement) || !statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue
      for (const declaration of statement.declarationList.declarations) {
        const initializer = declaration.initializer
        if (!initializer || !ts.isCallExpression(initializer)) continue
        const path = `${source.fileName.slice(0, -3)}.${declaration.name.getText(source)}`
        if (initializer.expression.getText(source) === 'query'
          || initializer.expression.getText(source) === 'mutation' && inventory.some(entry => entry.path === path && entry.functionType === 'mutation')) queries.push(path)
      }
    }
  }
  expect(queries.sort()).toEqual(inventory.map(entry => entry.path).sort())
  expect(inventory.every(entry => entry.handling.length > 0)).toBe(true)
  expect(inventory).toContainEqual({ path: 'learnV2Assistance.authorizePracticeAssistance', functionType: 'mutation', handling: 'post_seal_practice_authorization' })
  expect(inventory).toContainEqual({ path: 'learnV2PostSealTeaching.openPractice', functionType: 'mutation', handling: 'post_seal_practice_preparation' })
  expect(inventory).toContainEqual({ path: 'learnV2PostSealTeaching.publishFeedback', functionType: 'mutation', handling: 'post_seal_feedback_publication' })
})

test('the separation allowlist classifies generated artifacts and audited teaching operations', () => {
  const privateOrPersonal = new Set(['document', 'document_chunk', 'measurement_item', 'scoring_spec'])
  const artifacts = learnArtifactIdentityAdmissionArgsSchema.options.map(option => option.shape.kind.value)
    .filter(kind => !privateOrPersonal.has(kind))
  expect(Object.keys(LEARN_SEPARATION_ARTIFACT_SURFACES).sort()).toEqual(artifacts.sort())

  const teachingOperations = new Set(inventory.filter(entry => entry.handling === 'delivery' || entry.handling === 'media_locator'
    || entry.handling === 'message_metadata' || entry.handling === 'worker_ordinary_only' || entry.handling.startsWith('post_seal_')).map(entry => entry.path))
  for (const source of convexSources()) {
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ['defineTeachingRead', 'defineTeachingMutation'].includes(node.expression.getText(source))) {
        const definition = node.arguments[0]
        if (!definition || !ts.isObjectLiteralExpression(definition)) throw new Error(`Missing teaching definition in ${source.fileName}`)
        const name = definition.properties.find(property => ts.isPropertyAssignment(property) && property.name.getText(source) === 'name')
        if (!name || !ts.isPropertyAssignment(name) || !ts.isStringLiteral(name.initializer)) throw new Error(`Missing teaching name in ${source.fileName}`)
        teachingOperations.add(name.initializer.text)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  for (const operation of teachingOperations) expect(LEARN_SEPARATION_TEACHING_OPERATIONS, operation).toHaveProperty([operation])
  for (const surface of [...Object.values(LEARN_SEPARATION_TEACHING_OPERATIONS), ...Object.values(LEARN_SEPARATION_ARTIFACT_SURFACES)]) {
    expect(LEARN_SEPARATION_SURFACES, surface).toHaveProperty(surface)
  }
  const research = readFileSync(new URL('../../docs/research/learn-v2-separation-validator.md', import.meta.url), 'utf8')
  const documentedSurfaces = [...research.matchAll(/^\| `([a-z_]+)` \| (covered|withheld) \|/gm)].map(([, surface, disposition]) => [surface, disposition])
  expect(Object.fromEntries(documentedSurfaces)).toEqual(LEARN_SEPARATION_SURFACES)
  expect(isCoveredSeparationOperation('unlisted.generatedSurface')).toBe(false)
  expect(separationSurfaceDisposition('unlisted_generated_surface')).toBe('withheld')
})
