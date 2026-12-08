import { Network } from '../shared/database/networks'
import { WsNode } from '../shared/types'

/**
 * Derives WebSocket URL from RPC hostname.
 * Replaces 'rpc.' prefix with 'ws.' prefix for Caddy-proxied WebSocket connections.
 *
 * @param hostname - The RPC hostname (e.g., 'rpc.devnet.postfiat.org').
 * @returns The WebSocket URL (e.g., 'wss://ws.devnet.postfiat.org').
 */
function deriveWsUrl(hostname: string): string {
  if (hostname.startsWith('rpc.')) {
    return `wss://${hostname.replace('rpc.', 'ws.')}`
  }
  return ''
}

/**
 * Lists the nodes to open WebSocket connections to.
 *
 * Validations are stored as received, without checking their signatures again,
 * so they are only accepted from nodes run by the operator of this service:
 * the entry node of each network and the configured trusted nodes. Those nodes
 * verify every validation before relaying it, and each one relays the whole
 * network's validation stream, so a few of them give full coverage and
 * redundancy. Crawled peers are never used as a source.
 *
 * @param networks - The configured networks, each with its entry node.
 * @param trustedWsUrls - WebSocket URLs of the trusted nodes.
 * @param trustedNetwork - The network the trusted nodes belong to.
 * @returns The nodes to connect to.
 */
export default function getConnectionTargets(
  networks: Network[],
  trustedWsUrls: string[],
  trustedNetwork: string,
): WsNode[] {
  const entries: WsNode[] = networks.map((network) => ({
    ip: network.entry,
    ws_url: deriveWsUrl(network.entry),
    networks: network.id,
  }))
  const trustedNodes: WsNode[] = trustedWsUrls.map((url) => ({
    ip: new URL(url).hostname,
    ws_url: url,
    networks: trustedNetwork,
  }))

  return [...entries, ...trustedNodes]
}
