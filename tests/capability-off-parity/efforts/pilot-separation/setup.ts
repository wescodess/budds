import type { Backend } from '../../convex-test-adapter'
import type { Input } from '../../model'
import { accountDeletionSetup } from './account-deletion'
import { pilotOnlySetup } from './pilot-only'

export const setup = {
  ...pilotOnlySetup,
  ...accountDeletionSetup,
} satisfies Record<string, (t: Backend) => Promise<Input>>
