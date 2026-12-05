import type { Backend } from '../../convex-test-adapter'
import type { Input } from '../../model'
import { accountDeletionSetup } from './account-deletion'
import { adaptiveAndRetentionSetup } from './adaptive-and-retention'
import { audioSetup } from './audio'
import { exportAndAuthSetup } from './export-and-auth'
import { inertWritersSetup } from './inert-writers'
import { learnV2PlansAndSessionsSetup } from './learn-v2-plans-and-sessions'
import { measurementPlaneSetup } from './measurement-plane'
import { nitroRoutesSetup } from './nitro-routes'
import { pilotOnlySetup } from './pilot-only'
import { todayAdmissionSetup } from './today-admission'
import { workspaceAndCronsSetup } from './workspace-and-crons'

export const setup = {
  ...pilotOnlySetup,
  ...accountDeletionSetup,
  ...exportAndAuthSetup,
  ...audioSetup,
  ...learnV2PlansAndSessionsSetup,
  ...adaptiveAndRetentionSetup,
  ...inertWritersSetup,
  ...measurementPlaneSetup,
  ...todayAdmissionSetup,
  ...workspaceAndCronsSetup,
  ...nitroRoutesSetup,
} satisfies Record<string, (t: Backend) => Promise<Input>>
