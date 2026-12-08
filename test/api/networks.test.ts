import { Request, Response } from 'express'

import handleNetworks from '../../src/api/routes/v1/networks'
import { initializeDatabase, destroy, query } from '../../src/shared/database'
import networks from '../../src/shared/database/networks'

describe('networks endpoint', () => {
  beforeAll(async () => {
    await query('networks').delete('*')
    await initializeDatabase()
  })

  afterAll(async () => {
    await destroy()
  })

  test('should respond with success and returns all networks', async () => {
    const req = {} as Request
    const res = {
      send: jest.fn(),
      status: jest.fn().mockReturnThis(),
    } as unknown as Response

    await handleNetworks(req, res)

    const expectedResult = {
      result: 'success',
      count: networks.length,
      networks,
    }

    expect(res.send).toHaveBeenCalledWith(expectedResult)
  })

  test('makes the networks table match the configuration when the database is initialized', async () => {
    await query('networks').insert({
      id: '1',
      entry: 'unconfigured.example.com',
      port: 443,
      unls: '',
    })
    await query('networks')
      .where({ entry: networks[0].entry })
      .update({ id: 'stale', port: 1 })

    await initializeDatabase()

    const rows = (await query('networks').select(
      'id',
      'entry',
      'port',
    )) as Array<{
      id: string
      entry: string
      port: number
    }>
    expect(rows).toEqual(
      networks.map(({ id, entry, port }) => ({ id, entry, port })),
    )
  })
})
