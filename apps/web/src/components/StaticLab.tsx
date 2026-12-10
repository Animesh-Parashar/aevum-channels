// SPDX-License-Identifier: Apache-2.0
import { REPO_URL } from '../landing/Nav'

export const DEMO_VIDEO_URL = 'https://youtu.be/53gZO-TQtjw'
const DEMO_VIDEO_EMBED = 'https://www.youtube-nocookie.com/embed/53gZO-TQtjw'
const IMAGE = 'ghcr.io/animesh-parashar/aevum-channels:latest'

/** Lab tab of the hosted static preview: the live lab needs the demo server, so show how to run it. */
export function StaticLab() {
  const base = import.meta.env.BASE_URL
  return (
    <section className="lab" aria-labelledby="lab-title">
      <div className="lab-head">
        <p className="section-kicker">Live lab</p>
        <h2 id="lab-title">
          Run the mechanism, <span className="grad-text">live</span>
        </h2>
        <p className="intro">
          The lab drives a demo server that holds keys and sends real transactions, so this hosted page cannot run it. Watch the recorded run on Aevum testnet, or start the
          whole app yourself with one command.
        </p>
      </div>
      <div className="static-lab">
        <div className="step static-video">
          <h3 className="h-small">Recorded on QDay Aevum testnet</h3>
          <div className="video-frame">
            <iframe
              src={DEMO_VIDEO_EMBED}
              title="Aevum Channels demo on Aevum testnet"
              loading="lazy"
              allow="accelerometer; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            />
          </div>
          <p className="small muted">
            300 paid requests with 0 on-chain transactions, then one claim and one settle, an over-claim rejected, and the claim on the explorer.{' '}
            <a href={DEMO_VIDEO_URL} target="_blank" rel="noreferrer">
              Open on YouTube
            </a>
          </p>
        </div>
        <div className="step">
          <h3 className="h-small">Run it yourself (local fork of Aevum testnet, no keys needed)</h3>
          <pre className="pre">{`docker run --rm -p 8402:8402 \\\n  -e DEMO_CONTROLS=1 \\\n  ${IMAGE}\n\n# then open http://127.0.0.1:8402`}</pre>
          <p className="small muted">
            The image forks Aevum testnet with anvil, deploys the contracts and starts the server with this lab. Build it from source instead, or run against the real testnet
            with your own keys: see <a href={`${REPO_URL}/blob/main/docs/DOCKER.md`}>docs/DOCKER.md</a>.
          </p>
          <h3 className="h-small">Explore the lab with sample data</h3>
          <p className="small muted">
            Opens the same lab replaying a fixture. It is labelled MOCK DATA on every block: the values are samples, not measurements.
          </p>
          <a className="btn btn-secondary" href={`${base}?mock=1#lab`}>
            Open the lab in replay mode
          </a>
        </div>
      </div>
    </section>
  )
}
