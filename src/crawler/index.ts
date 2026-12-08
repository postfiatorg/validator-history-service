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

let runningCrawl: Promise<void> | undefined

// A failed crawl is logged and retried on the next interval; letting it reject
// would end the process. A crawl that is still running when the next interval
// fires is left to finish, so slow nodes cannot make crawls pile up.
async function crawl(): Promise<void> {
  if (runningCrawl !== undefined) {
    log.warn('Previous crawl is still running, skipping this interval')
    return
  }

  runningCrawl = crawlNetworks()
    .catch((err: unknown) => log.error('Crawl failed', err))
    .finally(() => {
      runningCrawl = undefined
    })

  await runningCrawl
}

// The timers are set before the first crawl, so a first crawl that never
// finishes cannot leave the process running without them.
async function main(): Promise<void> {
  await initializeDatabase()

  setInterval(() => {
    void crawl()
  }, CRAWL_INTERVAL)

  setInterval(() => {
    void locate()
  }, LOCATE_INTERVAL)

  await crawl()
  void locate()
}

// Without a database the crawler cannot work. Rethrowing ends the process, so
// the container restart policy retries instead of an idle process staying up.
main().catch((err: Error) => {
  log.error(`${err.message}`)
  throw err
})
