import nock from 'nock'
import { encodeNodePublic } from 'ripple-address-codec'

import Crawler from '../../src/crawler/crawl'
import { destroy, query, initializeDatabase } from '../../src/shared/database'
import { Node } from '../../src/shared/types'

import network2 from './fixtures/cyclic-network.json'
import nullNodeNetwork from './fixtures/null-ip-three-node-crawl.json'
import network1 from './fixtures/three-node-crawl.json'

async function crawl(ip: string): Promise<void> {
  await new Crawler().crawl({
    id: 'main',
    entry: ip,
    unls: ['vl.fake.example.com'],
  })
}

const NODE_PUBLIC_KEY_BYTES = 33
const CRAWL_PORT = 51235
const ENTRY_IP = '1.1.1.1'
const ENTRY_PUBLIC_KEY = network1.result[0].public_key

// saveNode does not wait for its insert, so rows are read after a short pause.
const flushDatabaseWrites = async (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 50)
  })

function nodePublicKey(fill: number): string {
  return encodeNodePublic(Buffer.alloc(NODE_PUBLIC_KEY_BYTES, fill))
}

function crawlResponse(
  publicKey: string,
  peers: unknown[],
): Record<string, unknown> {
  return {
    overlay: { active: peers },
    server: {
      pubkey_node: publicKey,
      complete_ledgers: '10-20',
      uptime: 1,
      build_version: '1.0.9',
    },
  }
}

function mockCrawlResponse(ip: string, peers: unknown[]): nock.Scope {
  return nock(`https://${ip}:${CRAWL_PORT}`)
    .get('/crawl')
    .reply(200, crawlResponse(ENTRY_PUBLIC_KEY, peers))
}

function reportedPeer(
  fields: Record<string, unknown>,
): Record<string, unknown> {
  return { complete_ledgers: '10-20', port: CRAWL_PORT, uptime: 1, ...fields }
}

describe('Runs test crawl', () => {
  beforeAll(async () => {
    await initializeDatabase()
  })

  afterAll(async () => {
    await destroy()
  })

  beforeEach(async () => {
    await query('connection_health').delete('*')
    await query('crawls').delete('*')
  })

  test('successfully crawls 3 node network', async () => {
    // Sets up mocking at endpoints specified in network1
    Object.keys(network1.peers).forEach((peer: string) => {
      nock(`https://${peer}:51235`)
        .get('/crawl')
        .reply(
          200,
          (network1.peers as Record<string, Record<string, unknown>>)[peer],
        )
    })
    await crawl('1.1.1.1')

    const results: Node[] = await query('crawls').select([
      'ip',
      'port',
      'public_key',
    ])

    expect(results).toContainEqual(network1.result[0])
    expect(results).toContainEqual(network1.result[1])
    expect(results).toContainEqual(network1.result[2])
  })

  test('successfully updates an existing ip and port to null', async () => {
    // Manually set endpoints to standard 3 node network
    Object.keys(network1.peers).forEach((peer: string) => {
      nock(`https://${peer}:51235`)
        .get('/crawl')
        .reply(
          200,
          (network1.peers as Record<string, Record<string, unknown>>)[peer],
        )
    })

    // Manually set same node endpoints to new network with a null ip/port
    Object.keys(nullNodeNetwork.peers).forEach((peer: string) => {
      nock(`https://${peer}:51235`)
        .get('/crawl')
        .reply(
          200,
          (nullNodeNetwork.peers as Record<string, Record<string, unknown>>)[
            peer
          ],
        )
    })
    await crawl('1.1.1.1')

    const initResults: Node[] = await query('crawls').select([
      'ip',
      'port',
      'public_key',
    ])

    // Ensure DB has registered standard nodes with IP addresses
    expect(initResults).toContainEqual(network1.result[0])
    expect(initResults).toContainEqual(network1.result[1])
    expect(initResults).toContainEqual(network1.result[2])

    await crawl('1.1.1.1')

    const modifiedResults: Node[] = await query('crawls').select([
      'ip',
      'port',
      'public_key',
    ])

    // Ensure DB has registered new nodes with a null ip/port
    expect(modifiedResults).toContainEqual(nullNodeNetwork.result[0])
    expect(modifiedResults).toContainEqual(nullNodeNetwork.result[1])
    expect(modifiedResults).toContainEqual(nullNodeNetwork.result[2])
  })

  test('successfully crawls cyclic node network', async () => {
    // Sets up mocking at endpoints specified in network2
    Object.keys(network2.peers).forEach((peer: string) => {
      nock(`https://${peer}:51235`)
        .get('/crawl')
        .reply(
          200,
          (network2.peers as Record<string, Record<string, unknown>>)[peer],
        )
    })
    await crawl('2.2.2.2')

    const results: Node[] = await query('crawls').select([
      'ip',
      'port',
      'public_key',
    ])

    expect(results).toContainEqual(network2.result[0])
    expect(results).toContainEqual(network2.result[1])
    expect(results).toContainEqual(network2.result[2])
  })

  test('handles rejection', async () => {
    nock(`https://2.2.2.23:51235`)
      .get('/crawl')
      .reply(200, network2.peers['2.2.2.23'])

    nock(`https://2.2.2.2:51235`)
      .get('/crawl')
      .reply(200, network2.peers['2.2.2.2'])

    nock(`https://3.3.3.3:51235`).get('/crawl').reply(403)

    await crawl('2.2.2.2')

    const results: Node[] = await query('crawls').select([
      'ip',
      'port',
      'public_key',
    ])

    expect(results).toContainEqual({
      ip: '3.3.3.3',
      port: 51235,
      public_key: 'n9LgkNWaPfRnxLKAgnSCMHRCyHBZsSdGBdRmyaYEArL3SBoq1EqK',
    })

    expect(results).toContainEqual({
      ip: '2.2.2.2',
      port: 51235,
      public_key: 'n9Mh83gUuY4hBXVD9geWHsyVwz5h32rjauLWQCZJVTEbCb5TYs21',
    })

    expect(results).toContainEqual({
      ip: '2.2.2.23',
      port: 51235,
      public_key: 'n9Kt2gdtxsYV6h4SAfHkRFUMU8gB6rDQ3MktiB3MMEDS9s9obu9b',
    })
  })

  describe('with unverified peer data', () => {
    afterEach(() => {
      nock.cleanAll()
      jest.restoreAllMocks()
    })

    test('skips peers whose key is not a node public key', async () => {
      const validPeerKey = nodePublicKey(1)
      mockCrawlResponse(ENTRY_IP, [
        reportedPeer({
          public_key:
            'nNotANodePublicKeyxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
        }),
        reportedPeer({ public_key: 'bm90IGEgbm9kZSBrZXk=', ip: '8.8.8.8' }),
        reportedPeer({ public_key: 12345, ip: '8.8.4.4' }),
        reportedPeer({ ip: '9.9.9.9' }),
        reportedPeer({ public_key: validPeerKey }),
      ])

      await crawl(ENTRY_IP)
      await flushDatabaseWrites()

      const results: Node[] = await query('crawls').select(['public_key'])
      expect(new Set(results.map((node) => node.public_key))).toEqual(
        new Set([ENTRY_PUBLIC_KEY, validPeerKey]),
      )
    })

    test('skips peers whose address is not a public IP and never contacts them', async () => {
      const nonPublicHosts = ['127.0.0.1', '10.0.0.5', 'internal.example.com']
      const unreachedScopes = nonPublicHosts.map((host) =>
        mockCrawlResponse(host, []),
      )
      mockCrawlResponse(ENTRY_IP, [
        ...nonPublicHosts.map((host, index) =>
          reportedPeer({ public_key: nodePublicKey(index + 1), ip: host }),
        ),
        reportedPeer({
          public_key: nodePublicKey(9),
          ip: '8.8.8.8/crawl-path',
        }),
        reportedPeer({
          public_key: nodePublicKey(10),
          ip: { host: '8.8.8.8' },
        }),
      ])

      await crawl(ENTRY_IP)
      await flushDatabaseWrites()

      const results: Node[] = await query('crawls').select(['public_key'])
      expect(results).toEqual([{ public_key: ENTRY_PUBLIC_KEY }])
      unreachedScopes.forEach((scope) => expect(scope.isDone()).toBe(false))
    })

    test('ignores a response whose own node key is not a node public key', async () => {
      nock(`https://${ENTRY_IP}:${CRAWL_PORT}`)
        .get('/crawl')
        .reply(200, {
          overlay: { active: [reportedPeer({ public_key: nodePublicKey(1) })] },
          server: { pubkey_node: 'nNotANodePublicKey' },
        })

      await crawl(ENTRY_IP)
      await flushDatabaseWrites()

      expect(await query('crawls').select(['public_key'])).toEqual([])
    })

    test('does not follow a redirect returned by a peer', async () => {
      const redirectTarget = mockCrawlResponse('9.9.9.9', [])
      nock(`https://8.8.8.8:${CRAWL_PORT}`)
        .get('/crawl')
        .reply(302, undefined, {
          Location: `https://9.9.9.9:${CRAWL_PORT}/crawl`,
        })
      mockCrawlResponse(ENTRY_IP, [
        reportedPeer({ public_key: nodePublicKey(1), ip: '8.8.8.8' }),
      ])

      await crawl(ENTRY_IP)

      expect(redirectTarget.isDone()).toBe(false)
    })

    test('ignores a response that lists more peers than a node can have', async () => {
      const tooManyPeers = Array.from({ length: 501 }, (_peer, index) =>
        reportedPeer({ public_key: nodePublicKey(index + 1) }),
      )
      mockCrawlResponse(ENTRY_IP, tooManyPeers)

      await crawl(ENTRY_IP)
      await flushDatabaseWrites()

      expect(await query('crawls').select(['public_key'])).toEqual([])
    })

    test('contacts an address once when several peers report it', async () => {
      let requests = 0
      nock(`https://8.8.8.8:${CRAWL_PORT}`)
        .persist()
        .get('/crawl')
        .reply(200, () => {
          requests += 1
          return crawlResponse(nodePublicKey(1), [])
        })
      mockCrawlResponse(ENTRY_IP, [
        reportedPeer({ public_key: nodePublicKey(1), ip: '8.8.8.8' }),
        reportedPeer({ public_key: nodePublicKey(2), ip: '8.8.8.8' }),
        reportedPeer({ public_key: nodePublicKey(3), ip: '::ffff:8.8.8.8' }),
      ])

      await crawl(ENTRY_IP)

      expect(requests).toBe(1)
    })

    test('stores only the known fields of a reported peer', async () => {
      const peerKey = nodePublicKey(1)
      mockCrawlResponse(ENTRY_IP, [
        reportedPeer({
          public_key: peerKey,
          server_state: 'full',
          io_latency_ms: 7,
          complete_shards: 'injected',
          unknown_column: 'injected',
        }),
      ])

      await crawl(ENTRY_IP)
      await flushDatabaseWrites()

      const rows = (await query('crawls')
        .select(['server_state', 'io_latency_ms', 'complete_shards', 'uptime'])
        .where({ public_key: peerKey })) as Array<Record<string, unknown>>
      expect(rows).toEqual([
        {
          server_state: null,
          io_latency_ms: null,
          complete_shards: null,
          uptime: 1,
        },
      ])
    })

    test('keeps crawling the other peers when one peer response cannot be processed', async () => {
      const brokenPeerKey = nodePublicKey(1)
      const healthyPeerKey = nodePublicKey(2)
      const MAX_LEDGERS_LENGTH = 255
      nock(`https://8.8.8.8:${CRAWL_PORT}`)
        .get('/crawl')
        .reply(200, {
          overlay: { active: [] },
          server: {
            pubkey_node: brokenPeerKey,
            complete_ledgers: Array.from({ length: MAX_LEDGERS_LENGTH + 1 }),
          },
        })
      nock(`https://9.9.9.9:${CRAWL_PORT}`)
        .get('/crawl')
        .reply(200, crawlResponse(healthyPeerKey, []))
      mockCrawlResponse(ENTRY_IP, [
        reportedPeer({ public_key: brokenPeerKey, ip: '8.8.8.8' }),
        reportedPeer({ public_key: healthyPeerKey, ip: '9.9.9.9' }),
      ])

      await crawl(ENTRY_IP)
      await flushDatabaseWrites()

      const rows = (await query('crawls')
        .select(['networks'])
        .where({ public_key: healthyPeerKey })) as Array<{ networks: string }>
      expect(rows).toEqual([{ networks: 'main' }])
    })

    test('does not reject when a crawl fails', async () => {
      jest
        .spyOn(
          Crawler.prototype as unknown as {
            crawlEndpoint: () => Promise<void>
          },
          'crawlEndpoint',
        )
        .mockRejectedValue(new Error('unexpected crawl failure'))

      await expect(crawl(ENTRY_IP)).resolves.toBeUndefined()
    })
  })
})
