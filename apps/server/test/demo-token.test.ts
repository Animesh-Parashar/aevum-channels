// SPDX-License-Identifier: Apache-2.0
import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { demoTokenGuard } from '../src/app.ts'
import { loadConfig, publicConfig } from '../src/config.ts'

describe('DEMO_TOKEN guard', () => {
  let url: string
  let close: () => void
  beforeAll(async () => {
    const app = express()
    app.use('/api/demo', demoTokenGuard('s3cret-token'))
    app.post('/api/demo/claim', (_req, res) => void res.json({ ok: true, message: 'claimed' }))
    app.get('/api/demo/claim', (_req, res) => void res.json({ get: true }))
    const http = app.listen(0, '127.0.0.1')
    await new Promise(r => http.once('listening', r))
    url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
    close = () => http.close()
  })
  afterAll(() => close())

  const post = (headers: Record<string, string> = {}) => fetch(`${url}/api/demo/claim`, { method: 'POST', headers })

  it('403 without the header', async () => {
    const r = await post()
    expect(r.status).toBe(403)
    expect(await r.json()).toMatchObject({ ok: false })
  })
  it('403 with a wrong token (same and different length)', async () => {
    expect((await post({ 'x-demo-token': 's3cret-tokeN' })).status).toBe(403)
    expect((await post({ 'x-demo-token': 's3cret' })).status).toBe(403)
    expect((await post({ 'x-demo-token': '' })).status).toBe(403)
  })
  it('200 with the right token', async () => {
    const r = await post({ 'x-demo-token': 's3cret-token' })
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ ok: true, message: 'claimed' })
  })
  it('only guards POST', async () => {
    expect((await fetch(`${url}/api/demo/claim`)).status).toBe(200)
  })
})

describe('/api/config demoControls', () => {
  const base = { MODE: 'fork', WEB_DIST: '0' }
  it('reports false / true / "token" and never the token itself', () => {
    expect(publicConfig(loadConfig({ ...base })).demoControls).toBe(false)
    expect(publicConfig(loadConfig({ ...base, DEMO_TOKEN: 'abc' })).demoControls).toBe(false)
    expect(publicConfig(loadConfig({ ...base, DEMO_CONTROLS: '1' })).demoControls).toBe(true)
    const pc = publicConfig(loadConfig({ ...base, DEMO_CONTROLS: '1', DEMO_TOKEN: 'abc-secret' }))
    expect(pc.demoControls).toBe('token')
    expect(JSON.stringify(pc)).not.toContain('abc-secret')
  })
})
