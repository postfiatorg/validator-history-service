import { BlockList, isIP } from 'net'

import axios, { AxiosRequestConfig } from 'axios'
import { unixTimeToRippleTime } from 'xrpl'
import { normalizeManifest } from 'xrpl-validator-domains'

import { getNetworks } from '../database'
import { UNL, UNLBlob, UNLV2, UNLValidator } from '../types'

import config from './config'
import logger from './logger'

const log = logger({ name: 'utils' })
const IPV6_PREFIX = /^::ffff:/u
const IPV4_FAMILY = 4

// Loopback, private, link-local, shared, documentation, multicast and reserved
// ranges: addresses a node on the public network can never be reached on.
const NON_PUBLIC_IPV4_SUBNETS: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
]
const NON_PUBLIC_IPV6_SUBNETS: Array<[string, number]> = [
  ['::', 127],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
]

const nonPublicAddresses = new BlockList()
NON_PUBLIC_IPV4_SUBNETS.forEach(([subnet, prefix]) =>
  nonPublicAddresses.addSubnet(subnet, prefix, 'ipv4'),
)
NON_PUBLIC_IPV6_SUBNETS.forEach(([subnet, prefix]) =>
  nonPublicAddresses.addSubnet(subnet, prefix, 'ipv6'),
)

/**
 * Converts an IPv6-mapped IPv4 address to a standard IPv4 address.
 *
 * @param ip - The input IP address string.
 * @returns The IPv4 address string.
 */
export function getIPv4Address(ip: string): string {
  return ip.replace(IPV6_PREFIX, '')
}

/**
 * Checks that a value is a literal IP address on the public internet. A
 * hostname is rejected, because what it resolves to is not known here.
 *
 * @param address - The value to check.
 * @returns Whether the value is a public IPv4 or IPv6 address.
 */
export function isPublicIpAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 0) {
    return false
  }
  return !nonPublicAddresses.check(
    address,
    family === IPV4_FAMILY ? 'ipv4' : 'ipv6',
  )
}

/**
 * Fetches the UNL.
 *
 * @param url - The url of the validator list being fetched.
 * @returns A promise that resolves to a parsed UNLBlob.
 */
export async function fetchValidatorList(url: string): Promise<UNLBlob> {
  try {
    const resp = await axios.get<UNL | UNLV2>(`http://${url}`)
    const unl = resp.data
    if ('blob' in unl) {
      return parseBlob(unl.blob)
    }
    return getActiveBlobV2(unl)
  } catch (err: unknown) {
    log.error(`Error fetching validator List for ${url}`, err)
    return Promise.reject()
  }
}

/**
 * Retrieves the most recent active UNLBlob from a UNLv2 object.
 *
 * An active UNLBlob for v2 is one whose effective time is the latest among those
 * where the current time falls within the effective and expiration range.
 *
 * @param unl - The input UNLv2 object.
 * @returns The active UNLBlob parsed from UNLV2 format.
 * @throws Error if no active blob found.
 */
export function getActiveBlobV2(unl: UNLV2): UNLBlob {
  let activeBlob
  for (const blobItem of unl.blobs_v2) {
    const currentBlob: UNLBlob = parseBlob(blobItem.blob)
    const now = unixTimeToRippleTime(Date.now())
    if (
      currentBlob.effective !== undefined &&
      currentBlob.effective <= now &&
      currentBlob.expiration >= now &&
      (!activeBlob ||
        (activeBlob.effective && currentBlob.effective > activeBlob.effective))
    ) {
      activeBlob = currentBlob
    }
  }
  if (!activeBlob) {
    throw new Error(
      `Unable to find an active blob for unl at ${unl.public_key}`,
    )
  }
  return activeBlob
}

/**
 * Parse a UNLBlob.
 *
 * @param blob - The UNLBlob to parse.
 * @returns The parsed UNLBlob.
 */
export function parseBlob(blob: string): UNLBlob {
  const buf = Buffer.from(blob, 'base64')
  const blobParsed = JSON.parse(buf.toString('ascii')) as UNLBlob
  return blobParsed
}

/**
 * Fetches the manifest for the public key (master or signing) from rippled.
 * Always uses the configured RPC admin server.
 *
 * @param key - The public key being queried.
 * @returns A promise that resolves the a hex string representation of the manifest.
 * @throws When http request fails.
 */
export async function fetchRpcManifest(
  key: string,
): Promise<string | undefined> {
  const url = `http://${config.rippled_rpc_admin_server}`
  const data = JSON.stringify({
    method: 'manifest',
    params: [{ public_key: `${key}` }],
  })
  const params: AxiosRequestConfig = {
    method: 'post',
    url,
    headers: {
      'Content-Type': 'application/json',
    },
    data,
  }

  try {
    const response = await axios(params)
    // TODO: Add type for manifest response.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- see TODO.
    const manifestB64: string = response.data.result?.manifest
    if (manifestB64) {
      const manifestHex = Buffer.from(manifestB64, 'base64')
        .toString('hex')
        .toUpperCase()
      return manifestHex
    }
    return undefined
  } catch {
    return Promise.resolve(undefined)
  }
}

/**
 * Fetches the UNL validators directly from the rippled node using the 'validators' admin command.
 *
 * @returns A promise that resolves to a UNLBlob containing the validators from the node.
 * @throws When the RPC request fails or returns invalid data.
 */
export async function fetchValidatorsFromRpc(): Promise<UNLBlob> {
  const url = `http://${config.rippled_rpc_admin_server}`
  const data = JSON.stringify({
    method: 'validators',
  })
  const params: AxiosRequestConfig = {
    method: 'post',
    url,
    headers: {
      'Content-Type': 'application/json',
    },
    data,
  }

  try {
    const response = await axios(params)
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- RPC response type not defined
    const result = response.data.result
    if (!result) {
      throw new Error('No result in validators RPC response')
    }

    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- RPC response type not defined
    const trustedValidatorKeys: string[] = result.trusted_validator_keys ?? []
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- RPC response type not defined
    const publisherLists: Array<{ list?: string[]; expiration?: string }> =
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- RPC response type not defined
      result.publisher_lists ?? []

    // Get manifests for each trusted validator key
    const validators: UNLValidator[] = []
    for (const validatorKey of trustedValidatorKeys) {
      const manifestHex = await fetchRpcManifest(validatorKey)
      if (manifestHex) {
        const manifestB64 = Buffer.from(manifestHex, 'hex').toString('base64')
        validators.push({
          validation_public_key: validatorKey,
          manifest: manifestB64,
        })
      }
    }

    // Construct UNLBlob from the RPC response
    const unlBlob: UNLBlob = {
      sequence: 1, // RPC doesn't provide sequence, using default
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- RPC response type not defined
      expiration: result.validation_quorum ?? 0,
      validators,
    }

    // If we have publisher lists with expiration, use the first one
    if (publisherLists.length > 0 && publisherLists[0].expiration) {
      const expirationDate = new Date(publisherLists[0].expiration)
      unlBlob.expiration = Math.floor(expirationDate.getTime() / 1000)
    }

    log.info(`Fetched ${validators.length} validators from rippled RPC`)
    return unlBlob
  } catch (err: unknown) {
    log.error(`Error fetching validators from rippled RPC`, err)
    return Promise.reject(err)
  }
}

/**
 * Helper to convert UNLblob to set of validator signing keys.
 *
 * @param blob - The UNL blob to be converted.
 * @returns The set of validator signing keys.
 */
function blobToValidators(blob: UNLBlob): Set<string> {
  const ret: Set<string> = new Set()
  blob.validators.forEach((val: UNLValidator) => {
    const manifestHex = Buffer.from(val.manifest, 'base64')
      .toString('hex')
      .toUpperCase()
    const manifest = normalizeManifest(manifestHex)
    if (manifest.signing_key) {
      ret.add(manifest.signing_key)
    }
  })
  return ret
}

/**
 * Returns core validator lists (mainnet, testnet, devnet).
 * Fetches validators directly from the rippled node using the 'validators' RPC command.
 *
 * @returns An array of sets containing the signing keys of validators on each list.
 */
export async function getLists(): Promise<Record<string, Set<string>>> {
  const lists = {}
  const promises: Array<Promise<void>> = []
  const networks = await getNetworks()
  networks.forEach(async (network) => {
    promises.push(
      fetchValidatorsFromRpc().then((blob) => {
        Object.assign(lists, {
          [network.id]: blobToValidators(blob),
        })
      }),
    )
  })
  await Promise.all(
    // The error has already been logged in fetchValidatorsFromRpc
    promises.map(async (promise) => promise.catch(async (err: unknown) => err)),
  )
  return lists
}

/**
 * Helper function that returns true there exists at least 1 overlap in two sets of strings. Undefined is ignored.
 *
 * @param set1 - Set of signing keys of validators in the first chain.
 * @param set2 - Set of signing keys of validators in the second chain.
 * @returns A boolean indicating whether there is overlap.
 */
export function overlaps(
  set1: Set<string | undefined>,
  set2: Set<string | undefined>,
): boolean {
  for (const str of set1) {
    if (str && set2.has(str)) {
      return true
    }
  }
  return false
}

/**
 * Determines whether the source rippled version is not later than the target rippled version.
 * Example usage: isNotLaterRippledVersion('1.10.0', '1.11.0') returns true.
 *                IsNotLaterRippledVersion('1.10.0', '1.10.0-b1') returns false.
 *
 * @param source -- The source rippled version.
 * @param target -- The target rippled version.
 * @returns True if source is earlier than target, false otherwise.
 */
// eslint-disable-next-line complexity -- Disabled for this util function.
export function isEarlierVersion(
  source: string | null | undefined,
  target: string | null | undefined,
): boolean {
  if (source === target) {
    return false
  }
  if (source === 'TBD' || !source) {
    return false
  }
  if (target === 'TBD' || !target) {
    return true
  }
  const sourceDecomp = source.split('.')
  const targetDecomp = target.split('.')
  const sourceMajor = parseInt(sourceDecomp[0], 10)
  const sourceMinor = parseInt(sourceDecomp[1], 10)
  const targetMajor = parseInt(targetDecomp[0], 10)
  const targetMinor = parseInt(targetDecomp[1], 10)
  // Compare major version
  if (sourceMajor !== targetMajor) {
    return sourceMajor < targetMajor
  }
  // Compare minor version
  if (sourceMinor !== targetMinor) {
    return sourceMinor < targetMinor
  }
  const sourcePatch = sourceDecomp[2].split('-')
  const targetPatch = targetDecomp[2].split('-')

  const sourcePatchVersion = parseInt(sourcePatch[0], 10)
  const targetPatchVersion = parseInt(targetPatch[0], 10)

  // Compare patch version
  if (sourcePatchVersion !== targetPatchVersion) {
    return sourcePatchVersion < targetPatchVersion
  }

  // Compare release version
  if (sourcePatch.length !== targetPatch.length) {
    return sourcePatch.length > targetPatch.length
  }

  if (sourcePatch.length === 2) {
    // Compare different release types
    if (!sourcePatch[1][0].startsWith(targetPatch[1][0])) {
      return sourcePatch[1] < targetPatch[1]
    }
    // Compare beta version
    if (sourcePatch[1].startsWith('b')) {
      return (
        parseInt(sourcePatch[1].slice(1), 10) <
        parseInt(targetPatch[1].slice(1), 10)
      )
    }
    // Compare rc version
    return (
      parseInt(sourcePatch[1].slice(2), 10) <
      parseInt(targetPatch[1].slice(2), 10)
    )
  }

  return false
}
