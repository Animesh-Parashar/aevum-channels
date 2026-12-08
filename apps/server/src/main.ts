#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { loadConfig } from './config.ts'
import { startServer } from './server.ts'

const server = await startServer(loadConfig()).catch(err => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
let closing = false
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    if (closing) process.exit(1)
    closing = true
    void server.close().finally(() => process.exit(0))
  })
}
