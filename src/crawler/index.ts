/* eslint-disable import/no-unused-modules -- Disable for index file. */
import 'dotenv/config'
import moment from 'moment'

import { initializeDatabase, getNetworks } from '../shared/database'
import logger from '../shared/utils/logger'

import Crawler from './crawl'
import locate from './locate'

const log = logger({ name: 'crawler-start' })
const LOCATE_INTERVAL = 24 * 60 * 60 * 1000
const CRAWL_INTERVAL = 2 * 60 * 1000

async function crawlNetworks(): Promise<void> {
  const crawlers: Crawler[] = []
  const startCrawl = moment.utc()
  const promises = []
  const networks = await getNetworks()
  for (const entry of networks) {
    const crawler = new Crawler()
    crawlers.push(crawler)
    promises.push(crawler.crawl(entry))
  }
  await Promise.all(promises)

  const duration = moment.utc().diff(startCrawl) / 1000
  const peers = crawlers.reduce(
    (size, crawler) => crawler.publicKeysSeen.size + size,
    0,
  )
  log.info(`Crawl took ${duration} seconds, ${peers} peers discovered`)
}

// A failed crawl is logged and retried on the next interval. Letting it reject
// would end the process, or on startup leave it running without its timers.
async function crawl(): Promise<void> {
  await crawlNetworks().catch((err: unknown) => log.error('Crawl failed', err))
}

async function main(): Promise<void> {
  await initializeDatabase()
  await crawl()
  void locate()

  setInterval(() => {
    void crawl()
  }, CRAWL_INTERVAL)

  setInterval(() => {
    void locate()
  }, LOCATE_INTERVAL)
}

// Without a database the crawler cannot work. Rethrowing ends the process, so
// the container restart policy retries instead of an idle process staying up.
main().catch((err: Error) => {
  log.error(`${err.message}`)
  throw err
})
