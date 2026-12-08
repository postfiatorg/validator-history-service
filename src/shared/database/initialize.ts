import logger from '../utils/logger'

import networks from './networks'
import addAmendmentsDataFromJSON from './update-amendments-from-json'
import { db, query } from './utils'

const log = logger({ name: 'database-initialize' })

// The configured networks are the only ones crawled and listened to, so rows
// that are not in the configuration are removed on every start.
async function seedNetworks(): Promise<void> {
  await query('networks')
    .whereNotIn(
      'entry',
      networks.map((network) => network.entry),
    )
    .delete()
    .catch((err: Error) =>
      log.error(`Error removing unconfigured networks: ${err.message}`),
    )

  await Promise.all(
    networks.map(async (network) =>
      query('networks')
        .insert({
          id: network.id,
          entry: network.entry,
          port: network.port,
          unls: network.unls.join(','),
        })
        .onConflict('entry')
        .ignore()
        .catch((err: Error) =>
          log.error(`Error seeding network ${network.entry}: ${err.message}`),
        ),
    ),
  )
}

export default async function initializeDatabase(): Promise<void> {
  await db().migrate.latest()
  await seedNetworks()
  await addAmendmentsDataFromJSON()
}
