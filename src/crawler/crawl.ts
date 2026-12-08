import moment, { Moment } from 'moment'
import { decodeNodePublic, encodeNodePublic } from 'ripple-address-codec'

import { query, saveNode } from '../shared/database'
import { Network } from '../shared/database/networks'
import { Crawl, Node } from '../shared/types'
import { getIPv4Address, isPublicIPv4Address } from '../shared/utils'
import logger from '../shared/utils/logger'

import crawlNode from './network'

const log = logger({ name: 'crawler' })
const TIME_FORMAT = 'YYYY-MM-DD HH:mm:ss[Z]'
const DEFAULT_PORT = 51235
const BASE58_MAX_LENGTH = 50

const LEDGER_RANGE = 100000

// A PostFiat node has far fewer peers than this. A response that lists more is
// not a real peer list and is ignored.
const MAX_PEERS_PER_NODE = 500

// Far above the size of any PostFiat network, so reported peers cannot make
// one crawl contact an unbounded number of hosts.
const MAX_ENDPOINTS_PER_CRAWL = 2000

/**
 *
 */
class Crawler {
  public readonly publicKeysSeen: Set<string>
  public readonly start: Moment

  private readonly endpointsCrawled: Set<string>

  private readonly connections: Map<
    string,
    { out: Set<string>; in: Set<string> }
  >

  /**
   * Initialize Crawler.
   */
  public constructor() {
    this.start = moment.utc()
    this.publicKeysSeen = new Set()
    this.endpointsCrawled = new Set()
    this.connections = new Map()
  }

  /**
   * Normalizes a public key to base58 form.
   *
   * @param publicKey - Public key in base64 or base58, as reported by a node.
   * @returns Public key in base58 form, or undefined if it is not a node public key.
   */
  private static normalizePublicKey(publicKey: unknown): string | undefined {
    if (typeof publicKey !== 'string') {
      return undefined
    }
    try {
      const base58PublicKey =
        publicKey.length > BASE58_MAX_LENGTH && publicKey.startsWith('n')
          ? publicKey
          : encodeNodePublic(Buffer.from(publicKey, 'base64'))
      decodeNodePublic(base58PublicKey)
      return base58PublicKey
    } catch {
      return undefined
    }
  }

  /**
   * Checks a peer taken from another node's /crawl response. That response is
   * unverified, so a peer is only used when its key is a node public key and
   * its address, if it has one, is a public IPv4 address. Only the fields the
   * crawler stores are kept; anything else the node reported is dropped.
   *
   * @param peer - The peer as reported by the crawled node.
   * @returns The peer with its public key in base58 form, or undefined if it must be ignored.
   */
  private static sanitizePeer(peer: Node): Node | undefined {
    const publicKey = Crawler.normalizePublicKey(peer.public_key)
    if (publicKey === undefined) {
      return undefined
    }
    if (
      peer.ip != null &&
      (typeof peer.ip !== 'string' ||
        !isPublicIPv4Address(getIPv4Address(peer.ip)))
    ) {
      return undefined
    }

    const { complete_ledgers, ip, port, type, uptime, version } = peer
    const storedFields = { complete_ledgers, ip, port, type, uptime, version }

    return {
      ...Object.fromEntries(
        Object.entries(storedFields).filter(
          ([_field, value]) => value !== undefined,
        ),
      ),
      public_key: publicKey,
    } as Node
  }

  /**
   * Helper function for determining if a node's newest ledger is close to the current network's range.
   *
   * @param thisCompleteLedgers - The `complete_ledgers` for the current node.
   * @param nodeCompleteLedgers - The `complete_ledgers` for the new node.
   * @returns Whether the network is in a valid range.
   */
  private static ledgerInRange(
    thisCompleteLedgers: unknown,
    nodeCompleteLedgers: unknown,
  ): boolean {
    const newestLedger = Crawler.getRecentLedger(thisCompleteLedgers)
    const nodeNewestLedger = Crawler.getRecentLedger(nodeCompleteLedgers)

    if (newestLedger == null || nodeNewestLedger == null) {
      return false
    }

    const intNewestLedger = parseInt(newestLedger, 10)
    const intNodeNewestLedger = parseInt(nodeNewestLedger, 10)
    return Math.abs(intNewestLedger - intNodeNewestLedger) <= LEDGER_RANGE
  }

  /**
   * Helper function to parse `complete_ledgers` and determine the most recent ledger
   * the node has seen.
   *
   * @param completeLedgers - The `complete_ledgers` value.
   * @returns The most recent ledger the node has seen.
   */
  private static getRecentLedger(completeLedgers: unknown): string | undefined {
    if (typeof completeLedgers !== 'string') {
      return undefined
    }
    const splitLedgers = completeLedgers.split('-')
    return splitLedgers[splitLedgers.length - 1]
  }

  /**
   * Starts network crawl at entry point host:port/crawl.
   *
   * @param network - The network to crawl.
   */
  public async crawl(network: Network): Promise<void> {
    const port = network.port ?? DEFAULT_PORT
    log.info(`Starting crawl at ${network.entry}:${port}`)

    // A crawl processes unverified responses from other nodes. One that cannot
    // be processed must fail this crawl only, not the process running it.
    try {
      await this.crawlEndpoint(network.entry, port, network.unls, port)
      await this.saveConnections(network.id)
    } catch (err: unknown) {
      log.error(`Crawl starting at ${network.entry}:${port} failed`, err)
    }
  }

  /**
   * Saves the connections to each node and updates the network that this node was found on.
   *
   * @param network - 'mainnet' 'testnet' or 'devnet'.
   */
  public async saveConnections(network: string): Promise<void> {
    for (const [key, connections] of this.connections) {
      void query('crawls')
        .where({ public_key: key })
        .update({
          inbound_count: connections.in.size,
          outbound_count: connections.out.size,
          networks: network,
        })
        .catch((err) =>
          log.error('Error updating crawls inbound outbound', err),
        )
    }
  }

  /**
   * Updates connections.
   *
   * @param key1 - Keys that connect.
   * @param key2 - Keys that connect.
   * @param inward - Is the connection in or out.
   */
  private updateConnections(key1: string, key2: string, inward: boolean): void {
    const connectionType = inward ? 'in' : 'out'
    const otherConnection = inward ? 'out' : 'in'

    let keys = this.connections.get(key1) ?? { in: new Set(), out: new Set() }
    keys[connectionType].add(key2)
    this.connections.set(key1, keys)

    keys = this.connections.get(key2) ?? { in: new Set(), out: new Set() }
    keys[otherConnection].add(key1)
    this.connections.set(key2, keys)
  }

  /**
   * Removes a node from the connections map.
   *
   * @param badNode - The bad node to remove from connections.
   */
  private removeConnection(badNode: string): void {
    this.connections.delete(badNode)
  }

  /**
   * Crawl endpoint at host:port/crawl. Remove if the UNL is a different network.
   *
   * @param host - Hostname or ip address of peer.
   * @param port - Port to hit /crawl endpoint.
   * @param unls - List of UNLs on the current network.
   * @returns A list of Nodes.
   */
  private async crawlNode(
    host: string,
    port: number,
    unls: string[],
  ): Promise<Crawl | undefined> {
    return crawlNode(host, port).then((crawl) => {
      if (crawl == null) {
        return crawl
      }
      const { node_unl } = crawl
      const isRpcOnly = unls.length === 1 && unls[0] === 'rpc'
      if (node_unl && !isRpcOnly && !unls.includes(node_unl)) {
        this.removeConnection(host)
        return undefined
      }
      return crawl
    })
  }

  /**
   * Crawls endpoint at host:port/crawl.
   *
   * @param host - Hostname or ip address of peer.
   * @param port - Port to hit /crawl endpoint.
   * @param unls - List of UNLs on the current network.
   * @param networkPort - The expected port for this network (used to filter foreign peers).
   * @returns Void.
   */
  private async crawlEndpoint(
    host: string,
    port: number,
    unls: string[],
    networkPort: number,
  ): Promise<void> {
    const nodes: Crawl | undefined = await this.crawlNode(host, port, unls)

    if (nodes === undefined) {
      return
    }

    const { active_nodes } = nodes
    const publicKey = Crawler.normalizePublicKey(nodes.this_node.public_key)

    if (publicKey === undefined || active_nodes.length > MAX_PEERS_PER_NODE) {
      log.warn(`Ignoring the /crawl response of ${host}:${port}`)
      return
    }

    const this_node = { ...nodes.this_node, public_key: publicKey }

    const entryNode = {
      ...this_node,
      start: this.start.format(TIME_FORMAT),
    }

    // If we are saving the node outside of peer iterations, we do not want to force missing parameters to null
    const promises: Array<Promise<void>> = [saveNode(entryNode, false)]

    for (const peer of active_nodes) {
      promises.push(...this.processPeer(this_node, peer, unls, networkPort))
    }

    await Promise.all(promises)
  }

  /**
   * Records a peer reported by a crawled node and crawls it in turn.
   *
   * @param thisNode - The crawled node that reported the peer.
   * @param peer - The peer as reported by the crawled node.
   * @param unls - List of UNLs on the current network.
   * @param networkPort - The expected port for this network (used to filter foreign peers).
   * @returns The pending database write and crawl for the peer.
   */
  private processPeer(
    thisNode: Node,
    peer: Node,
    unls: string[],
    networkPort: number,
  ): Array<Promise<void>> {
    const node = Crawler.sanitizePeer(peer)

    if (
      node === undefined ||
      !Crawler.ledgerInRange(thisNode.complete_ledgers, node.complete_ledgers)
    ) {
      return []
    }

    const peerOnWrongPort =
      node.port !== undefined && Number(node.port) !== networkPort

    this.updateConnections(
      thisNode.public_key,
      node.public_key,
      node.type === 'in',
    )

    if (this.publicKeysSeen.has(node.public_key)) {
      return []
    }

    this.publicKeysSeen.add(node.public_key)

    if (peerOnWrongPort) {
      return []
    }

    const dbNode = {
      ...node,
      start: this.start.format(TIME_FORMAT),
    }
    const promises: Array<Promise<void>> = [saveNode(dbNode, true)]

    if (node.ip != null && node.port !== undefined) {
      promises.push(this.crawlPeer(getIPv4Address(node.ip), unls, networkPort))
    }

    return promises
  }

  /**
   * Crawls a reported peer, unless its endpoint was already crawled or the
   * crawl has reached its endpoint limit.
   *
   * @param ip - The public IPv4 address of the peer.
   * @param unls - List of UNLs on the current network.
   * @param networkPort - The peer port of this network.
   * @returns Void.
   */
  private async crawlPeer(
    ip: string,
    unls: string[],
    networkPort: number,
  ): Promise<void> {
    const endpoint = `${ip}:${networkPort}`

    if (
      this.endpointsCrawled.has(endpoint) ||
      this.endpointsCrawled.size >= MAX_ENDPOINTS_PER_CRAWL
    ) {
      return
    }

    this.endpointsCrawled.add(endpoint)

    // One peer whose response cannot be processed must not stop the crawl of
    // the others.
    await this.crawlEndpoint(ip, networkPort, unls, networkPort).catch(
      (err: unknown) => log.error(`Crawl of peer ${ip} failed`, err),
    )
  }
}

export default Crawler
