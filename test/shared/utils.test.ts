import { getIPv4Address, isPublicIPv4Address } from '../../src/shared/utils'

test('should strip IPv6 prefix', () => {
  expect(getIPv4Address('::ffff:145.239.232.123')).toBe('145.239.232.123')
})

test('should return plain IPv4 unchanged', () => {
  expect(getIPv4Address('145.239.232.123')).toBe('145.239.232.123')
})

test('should return plain hostname unchanged', () => {
  expect(getIPv4Address('p2p.livenet.ripple.com')).toBe(
    'p2p.livenet.ripple.com',
  )
})

describe('isPublicIPv4Address', () => {
  test.each(['145.239.232.123', '8.8.8.8'])(
    'accepts the public address %s',
    (address) => {
      expect(isPublicIPv4Address(address)).toBe(true)
    },
  )

  test.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
  ])('rejects the non-public address %s', (address) => {
    expect(isPublicIPv4Address(address)).toBe(false)
  })

  test.each([
    '2a01:4f8:c0c:1234::1',
    '::1',
    '::7f00:1',
    '::8.8.8.8',
    '::ffff:8.8.8.8',
    'fe80::1%eth0',
  ])('rejects the IPv6 address %s', (address) => {
    expect(isPublicIPv4Address(address)).toBe(false)
  })

  test.each(['node.example.com', '8.8.8.8/path', '127.1', '2130706433', ''])(
    'rejects %s, which is not a literal IP address',
    (address) => {
      expect(isPublicIPv4Address(address)).toBe(false)
    },
  )
})
