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

  test('removes networks that are not configured when the database is initialized', async () => {
    await query('networks').insert({
      id: '1',
      entry: 'unconfigured.example.com',
      port: 443,
      unls: '',
    })

    await initializeDatabase()

    const entries = (await query('networks').select('entry')) as Array<{
      entry: string
    }>
    expect(entries).toEqual(networks.map(({ entry }) => ({ entry })))
  })
})
