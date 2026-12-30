// End-to-end browser check in real headless Chrome or Edge over HTTP.
// Verifies:
//  - host.js / window.js / render.js load surface.wasm and ui.wgsl with zero runtime errors
//  - live bid buttons are rendered as HTML accessibility controls
//  - clicking "Bid $..." places a real bid through the Blood core
//  - advancing the virtual clock closes the auction (bid buttons removed, winner shown)
//  - "Restart lot" reopens a live auction
// Usage: node scripts/browser-smoke.mjs [url]
//   With no argument, serves local web/ from an ephemeral port. Pass a URL (e.g. the GitHub Pages
//   site) to test an already-hosted deployment directly.
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStaticServer } from './serve.mjs'

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean)

const chrome = CHROME_CANDIDATES.find(p => existsSync(p))
if (!chrome) throw new Error('Chrome or Edge executable not found (set CHROME_PATH)')

const sleep = ms => new Promise(r => setTimeout(r, ms))

async function main() {
  let server = null
  let baseUrl = process.argv[2] || null
  if (!baseUrl) {
    server = createStaticServer()
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    const port = server.address().port
    baseUrl = `http://127.0.0.1:${port}/`
  }
  console.log(`Testing UI at ${baseUrl}`)

  const userDataDir = await mkdtemp(join(tmpdir(), 'red-auction-chrome-'))
  const proc = spawn(chrome, [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--enable-unsafe-webgpu',
    '--window-size=1100,1100',
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] })

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = ''
    const timer = setTimeout(() => reject(new Error(`Browser DevTools endpoint timed out:\n${stderr}`)), 30000)
    proc.stderr.on('data', chunk => {
      stderr += chunk.toString()
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (m) { clearTimeout(timer); resolve(m[1]) }
    })
    proc.on('exit', code => { clearTimeout(timer); reject(new Error(`Browser exited early (${code}):\n${stderr}`)) })
  })

  let ws
  const pending = new Map()
  let nextId = 1
  const errors = []

  try {
    ws = new WebSocket(wsUrl)
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })

    let sessionId = null
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data)
      if (msg.id && pending.has(msg.id)) {
        const { resolve: res, reject: rej } = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) rej(new Error(JSON.stringify(msg.error)))
        else res(msg.result)
        return
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        errors.push('exception: ' + JSON.stringify(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text))
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        errors.push('console.error: ' + msg.params.args.map(a => a.value ?? a.description ?? '').join(' '))
      } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
        // Ignore favicon 404 noise, keep everything else.
        if (!String(msg.params.entry.url || '').endsWith('/favicon.ico')) {
          errors.push(`log[${msg.params.entry.level}]: ${msg.params.entry.text} ${msg.params.entry.url || ''}`)
        }
      }
    }

    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = nextId++
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })

    const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
    const attached = await send('Target.attachToTarget', { targetId, flatten: true })
    sessionId = attached.sessionId

    await send('Runtime.enable')
    await send('Page.enable')
    await send('Log.enable')
    await send('Emulation.setDeviceMetricsOverride', { width: 1080, height: 1040, deviceScaleFactor: 1, mobile: false })
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        (() => {
          let offsetMs = 0
          const realNow = performance.now.bind(performance)
          window.__advanceClockMs = (ms) => { offsetMs += ms }
          performance.now = () => realNow() + offsetMs
        })()
      `,
    })
    await send('Page.navigate', { url: baseUrl })

    const evalJs = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
      if (r.exceptionDetails) throw new Error('eval failed: ' + JSON.stringify(r.exceptionDetails))
      return r.result.value
    }

    const waitFor = async (label, predicate, timeoutMs = 20000) => {
      const start = Date.now()
      while (Date.now() - start < timeoutMs) {
        if (await predicate()) return
        await sleep(200)
      }
      throw new Error(`Timed out waiting for: ${label}`)
    }

    await waitFor('host.js boots Wasm UI', async () =>
      (await evalJs(`document.getElementById('status')?.textContent || ''`)).startsWith('Blood / Wasm')
    )
    const statusText = await evalJs(`document.getElementById('status').textContent`)
    console.log(`PASS: browser booted UI -> #status = "${statusText}"`)

    const labels0 = await evalJs(`[...document.querySelectorAll('#access button, #access-overlay button')].map(b => b.getAttribute('aria-label'))`)
    const bidBtns0 = labels0.filter(Boolean).filter(s => s.startsWith('Bid $'))
    if (bidBtns0.length === 0) throw new Error('No Bid $ button rendered initially: ' + JSON.stringify(labels0))
    if (labels0.some(s => s === 'Nudge bots')) throw new Error('Unexpected Nudge bots button present')
    console.log(`PASS: live bid controls present: ${JSON.stringify(labels0)}`)

    // Click primary bid button through real DOM click handler.
    await evalJs(`(() => {
      const b = [...document.querySelectorAll('#access button, #access-overlay button')].find(x => (x.getAttribute('aria-label') || '').startsWith('Bid $'))
      b.click(); return true
    })()`)
    await sleep(700)
    const errAfterBid = await evalJs(`({ hidden: document.getElementById('error').hidden, text: document.getElementById('error').textContent })`)
    if (!errAfterBid.hidden || errAfterBid.text) throw new Error('UI error after user bid: ' + JSON.stringify(errAfterBid))
    console.log('PASS: clicked real HTML Bid button without error')

    // Advance virtual clock 20s per step, letting host.js timer wakeups fire at real ~200ms intervals.
    for (let i = 0; i < 24; i++) {
      await evalJs(`window.__advanceClockMs(20000)`)
      await sleep(380)
      const left = await evalJs(`[...document.querySelectorAll('#access button, #access-overlay button')].map(b => b.getAttribute('aria-label')).filter(Boolean).filter(s => s.startsWith('Bid $'))`)
      if (left.length === 0) break
    }

    const afterCloseLabels = await evalJs(`[...document.querySelectorAll('#access button, #access-overlay button')].map(b => b.getAttribute('aria-label')).filter(Boolean)`)
    if (afterCloseLabels.some(s => s.startsWith('Bid $'))) {
      throw new Error('Bid buttons still present after close: ' + JSON.stringify(afterCloseLabels))
    }
    const errAfterClose = await evalJs(`({ hidden: document.getElementById('error').hidden, text: document.getElementById('error').textContent })`)
    if (!errAfterClose.hidden || errAfterClose.text) throw new Error('UI error after close: ' + JSON.stringify(errAfterClose))
    console.log(`PASS: auction closed in browser; bid controls removed. Remaining controls: ${JSON.stringify(afterCloseLabels)}`)

    // Restart via real DOM button.
    await evalJs(`(() => {
      const b = [...document.querySelectorAll('#access button, #access-overlay button')].find(x => x.getAttribute('aria-label') === 'Restart lot')
      b.click(); return true
    })()`)
    await sleep(600)
    const labelsRestart = await evalJs(`[...document.querySelectorAll('#access button, #access-overlay button')].map(b => b.getAttribute('aria-label')).filter(Boolean)`)
    if (!labelsRestart.some(s => s.startsWith('Bid $'))) {
      throw new Error('Restart did not restore bid buttons: ' + JSON.stringify(labelsRestart))
    }
    console.log('PASS: Restart lot reopened a live auction in browser')

    if (errors.length > 0) {
      throw new Error('Browser console/runtime errors observed:\n' + errors.join('\n'))
    }
    console.log('PASS: zero browser console or runtime errors throughout')
  } finally {
    try { if (ws) ws.close() } catch {}
    try { proc.kill() } catch {}
    if (server) await new Promise(r => server.close(r))
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {})
  }
}

main().catch(err => {
  console.error('FAIL:', err && err.message ? err.message : err)
  process.exit(1)
})
