// SPDX-License-Identifier: Apache-2.0
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { liveTransport, mockTransport, type Fixture, type Transport } from './lib/transport'
import './theme.css'
import './styles.css'

async function pickTransport(): Promise<Transport> {
  const q = new URLSearchParams(location.search)
  if (q.get('mock') === '1') {
    // Loaded lazily so the fixture never ships in the live bundle's main chunk.
    const fixture = (await import('./mock/fixture.json')).default as unknown as Fixture
    return mockTransport(fixture, { speed: Number(q.get('speed') ?? 1) || 1 })
  }
  return liveTransport()
}

pickTransport().then((transport) => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App transport={transport} />
    </StrictMode>,
  )
})
