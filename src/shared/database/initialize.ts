import networks from './networks'
import addAmendmentsDataFromJSON from './update-amendments-from-json'
import { db, query } from './utils'

// The configured networks are the only ones crawled and listened to, so the
// table is made to match the configuration on every start. A failure here
// rejects and stops the start, because running on leftover rows is not safe.
async function seedNetworks(): Promise<void> {
  await query('networks')
    .whereNotIn(
      'entry',
      networks.map((network) => network.entry),
    )
    .delete()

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
        .merge(),
    ),
  )
}

export default async function initializeDatabase(): Promise<void> {
  await db().migrate.latest()
  await seedNetworks()
  await addAmendmentsDataFromJSON()
}
