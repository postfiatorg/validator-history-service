import getConnectionTargets from '../../src/connection-manager/connection-targets'
import { Network } from '../../src/shared/database/networks'

const network: Network = {
  id: 'test',
  entry: 'rpc.testnet.postfiat.org',
  port: 2559,
  unls: ['rpc'],
}

describe('getConnectionTargets', () => {
  test('connects to the entry node over its derived WebSocket URL', () => {
    expect(getConnectionTargets([network], [], 'test')).toEqual([
      {
        ip: 'rpc.testnet.postfiat.org',
        ws_url: 'wss://ws.testnet.postfiat.org',
        networks: 'test',
      },
    ])
  })

  test('adds every trusted node after the entry node', () => {
    const targets = getConnectionTargets(
      [network],
      ['wss://ws-archive.testnet.postfiat.org', 'wss://96.30.199.55:6005'],
      'test',
    )

    expect(targets.slice(1)).toEqual([
      {
        ip: 'ws-archive.testnet.postfiat.org',
        ws_url: 'wss://ws-archive.testnet.postfiat.org',
        networks: 'test',
      },
      {
        ip: '96.30.199.55',
        ws_url: 'wss://96.30.199.55:6005',
        networks: 'test',
      },
    ])
  })

  test('leaves the WebSocket URL empty for an entry that is not an rpc host', () => {
    const targets = getConnectionTargets(
      [{ ...network, entry: 'node.example.com' }],
      [],
      'test',
    )

    expect(targets).toEqual([
      { ip: 'node.example.com', ws_url: '', networks: 'test' },
    ])
  })
})
