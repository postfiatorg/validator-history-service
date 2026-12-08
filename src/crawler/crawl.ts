import moment, { Moment } from 'moment'
import { decodeNodePublic, encodeNodePublic } from 'ripple-address-codec'

import { query, saveNode } from '../shared/database'
import { Network } from '../shared/database/networks'
import { Crawl, Node } from '../shared/types'
import { getIPv4Address, isPublicIpAddress } from '../shared/utils'
import logger from '../shared/utils/logger'

import crawlNode from './network'

const log = logger({ name: 'crawler' })
const TIME_FORMAT = 'YYYY-MM-DD HH:mm:ss[Z]'
const DEFAULT_PORT = 51235
const BASE58_MAX_LENGTH = 50

const LEDGER_RANGE = 100000

// Far above the size of any PostFiat network, so a node that reports an
// endless peer list cannot make one crawl contact an unbounded number of hosts.
const MAX_NODES_PER_CRAWL = 2000

/**
 *
 */
class Crawler {
  public readonly publicKeysSeen: Set<string>
  public readonly start: Moment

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
   * its address, if it has one, is a public IP address.
   *
   * @param peer - The peer as reported by the crawled node.
   * @returns The peer with its public key in base58 form, or undefined if it must be ignored.
   */
  private static sanitizePeer(peer: Node): Node | undefined {
    const publicKey = Crawler.normalizePublicKey(peer.public_key)
    if (publicKey === undefined) {
      return undefined
    }
    if (peer.ip == null) {
      return { ...peer, public_key: publicKey }
    }
    if (
      typeof peer.ip !== 'string' ||
      !isPublicIpAddress(getIPv4Address(peer.ip))
    ) {
      return undefined
    }
    return { ...peer, public_key: publicKey }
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
   * Decides whether a peer reported by a crawled node is processed in this crawl.
   *
   * @param thisNode - The crawled node that reported the peer.
   * @param peer - The peer as reported by the crawled node.
   * @returns The checked peer, or undefined if it must be skipped.
   */
  private acceptPeer(thisNode: Node, peer: Node): Node | undefined {
    const node = Crawler.sanitizePeer(peer)

    if (
      node === undefined ||
      !Crawler.ledgerInRange(thisNode.complete_ledgers, node.complete_ledgers)
    ) {
      return undefined
    }

    const isNewNode = !this.publicKeysSeen.has(node.public_key)
    if (isNewNode && this.publicKeysSeen.size >= MAX_NODES_PER_CRAWL) {
      return undefined
    }

    return node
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

    const { this_node, active_nodes } = nodes

    if (Crawler.normalizePublicKey(this_node.public_key) === undefined) {
      return
    }

    const entryNode = {
      ...this_node,
      start: this.start.format(TIME_FORMAT),
    }

    // If we are saving the node outside of peer iterations, we do not want to force missing parameters to null
    const promises: Array<Promise<void>> = [saveNode(entryNode, false)]

    for (const peer of active_nodes) {
      const node = this.acceptPeer(this_node, peer)

      if (node === undefined) {
        continue
      }

      const peerOnWrongPort =
        node.port !== undefined && Number(node.port) !== networkPort

      this.updateConnections(
        this_node.public_key,
        node.public_key,
        node.type === 'in',
      )

      if (this.publicKeysSeen.has(node.public_key)) {
        continue
      }

      this.publicKeysSeen.add(node.public_key)

      if (!peerOnWrongPort) {
        const dbNode = {
          ...node,
          start: this.start.format(TIME_FORMAT),
        }
        promises.push(saveNode(dbNode, true))
      }

      if (node.ip == null || node.port === undefined || peerOnWrongPort) {
        continue
      }

      const ip = getIPv4Address(node.ip)
      promises.push(
        this.crawlEndpoint(ip, node.port, unls, networkPort).catch(
          (err: unknown) => log.error(`Crawl of peer ${ip} failed`, err),
        ),
      )
    }

    await Promise.all(promises)
  }
}

export default Crawler
