# PostFiat Validator History Service

This is a fork of the [Ripple Validator History Service](https://github.com/ripple/validator-history-service), adapted for the PostFiat network.

## PostFiat Networks

| Network | RPC Endpoint | WebSocket | Network ID |
|---------|--------------|-----------|------------|
| Devnet  | `rpc.devnet.postfiat.org:5006` | `wss://rpc.devnet.postfiat.org` | `dev` |
| Testnet | `rpc.testnet.postfiat.org:5006` | `wss://rpc.testnet.postfiat.org` | `test` |
| Mainnet | `rpc.postfiat.org:5006` | `wss://rpc.postfiat.org` | `main` |

## Differences from Upstream

### UNL Handling
- UNL validators are fetched directly from the connected rippled node using the `validators` RPC command
- No external UNL domain is required; set `RIPPLED_RPC_ADMIN` to a node with admin access

### Configuration
- Environment files pre-configured for PostFiat networks (`.env.devnet`, `.env.testnet`)
- `NETWORK_ID` variable identifies the network for database records

### Trusted Data Sources
- Only the configured network is tracked. The upstream `get_network` endpoint, which let any caller register a new network entry point, is removed, and network rows that are not in the configuration are deleted on start
- The connection manager accepts validations only from the entry node and the nodes listed in `TRUSTED_WS_URLS`, never from crawled peers. VHS stores validations without checking their signatures again, so every source must be a node the operator runs: those nodes verify each validation before relaying it
- The crawler treats every `/crawl` response as unverified: a peer is used only if its key is a node public key and its address, if present, is a public IPv4 address; redirects are not followed, and a crawl that fails is retried on the next interval instead of ending the process

### Docker Images
- Published to Docker Hub under `agtipft/validator-history-service`
- Tags: `devnet-latest`, `testnet-latest`

## Related Resources

- [PostFiat Documentation](https://docs.postfiat.org)
- [PostFiat GitHub](https://github.com/postfiatorg)
