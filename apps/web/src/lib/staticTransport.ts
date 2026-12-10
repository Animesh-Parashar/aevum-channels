// SPDX-License-Identifier: Apache-2.0
/**
 * Transport for the hosted static preview (GitHub Pages). There is no demo server: the config comes
 * from the committed deployment record, nothing is fetched, and no number is invented. The landing
 * tabs read the bench files at build time; the Lab tab explains how to run the live demo.
 */
import deployment from '../../../../deployments/aevum-testnet.json'
import type { LabConfig } from './types'
import type { Transport } from './transport'

const never = <T,>() => new Promise<T>(() => {})

export function staticTransport(): Transport {
  const config: LabConfig = {
    network: `eip155:${deployment.chainId}`,
    chainId: deployment.chainId,
    mode: 'testnet',
    rpcUrl: deployment.rpc,
    explorer: deployment.explorer,
    contracts: {
      settlement: deployment.contracts.x402BatchSettlement.address,
      collector: deployment.contracts.ERC3009DepositCollector.address,
      token: deployment.token.address,
    },
    demoControls: false,
  }
  return {
    mock: false,
    static: true,
    getConfig: async () => config,
    getStatus: never,
    getBench: never,
    subscribe: (_onEvent, onConn) => (onConn('static'), () => {}),
    post: async () => ({ httpStatus: 0, body: { ok: false, error: 'static preview: no demo server' } }),
    probeQuote: async () => ({ httpStatus: 0, error: 'static preview: no demo server' }),
  }
}
