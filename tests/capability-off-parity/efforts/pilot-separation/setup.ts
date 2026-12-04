import type { Backend } from '../../convex-test-adapter'
import type { Input } from '../../model'
import { pilotOnlySetup } from './pilot-only'

export const setup = {
  ...pilotOnlySetup,
} satisfies Record<string, (t: Backend) => Promise<Input>>
