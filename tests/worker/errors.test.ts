import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { ApiError, handleError, jsonError } from '../../src/worker/http/errors'

describe('ApiError', () => {
  it('carries code, status and message', () => {
    const error = new ApiError('NOT_FOUND', 404, '找不到文件')

    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('ApiError')
    expect(error.code).toBe('NOT_FOUND')
    expect(error.status).toBe(404)
    expect(error.message).toBe('找不到文件')
  })
})

describe('jsonError', () => {
  it('serializes an ApiError into the standard envelope', async () => {
    const app = new Hono()
    app.get('/', (c) => jsonError(c, new ApiError('FORBIDDEN', 403, '没有权限')))

    const response = await app.request('/')

    expect(response.status).toBe(403)
    expect(response.headers.get('content-type')).toContain('application/json')
    await expect(response.json()).resolves.toEqual({
      error: { code: 'FORBIDDEN', message: '没有权限' },
    })
  })
})

describe('handleError', () => {
  it('keeps the status and message of an ApiError', async () => {
    const app = new Hono()
    app.get('/', (c) => handleError(c, new ApiError('NAME_CONFLICT', 409, '名称已存在')))

    const response = await app.request('/')

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toEqual({
      error: { code: 'NAME_CONFLICT', message: '名称已存在' },
    })
  })

  it('maps unknown errors to a generic 500 without leaking details', async () => {
    const app = new Hono()
    app.get('/', (c) => handleError(c, new Error('database password is hunter2')))

    const response = await app.request('/')

    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toEqual({
      error: { code: 'INTERNAL_ERROR', message: '服务器内部错误' },
    })
  })
})
