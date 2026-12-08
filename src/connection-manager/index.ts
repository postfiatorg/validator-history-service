/* eslint-disable import/no-unused-modules -- Disable for index file. */
import 'dotenv/config'

import { initializeDatabase } from '../shared/database'

import agreement from './agreement'
import startConnections from './connections'
import { doManifestJobs } from './manifests'

async function start(): Promise<void> {
  await initializeDatabase()
  // Migrate manifests from the legacy database. This will be removed once the service has collected enough manifests.
  // await migrate()
  await startConnections()
  await doManifestJobs()
  agreement.start()
}

void start()
