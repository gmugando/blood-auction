// Captures docs/screenshot.png from a self-contained ephemeral local server using real
// headless Chrome/Edge with WebGPU enabled (no pre-running server or fixed port required).
// Usage: node scripts/screenshot.mjs [outPath] [url]
//   outPath defaults to docs/screenshot.png
//   url (optional) overrides the built-in ephemeral server URL
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createStaticServer } from './serve.mjs'

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
const outPath = resolve(process.argv[2] || join(repoRoot, 'docs', 'screenshot.png'))
const explicitUrl = process.argv[3] || null

const candidates = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean)
const chrome = candidates.find(p => existsSync(p))
if (!chrome) throw new Error('Chrome or Edge not found (set CHROME_PATH)')

const sleep = ms => new Promise(r => setTimeout(r, ms))

let server = null
let url = explicitUrl
if (!url) {
  server = createStaticServer()
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${server.address().port}/`
}

const userDataDir = await mkdtemp(join(tmpdir(), 'blood-auction-shot-'))
const proc = spawn(chrome, [
  '--headless=new',
  '--remote-debugging-port=0',
  `--user-data-dir=${userDataDir}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--enable-unsafe-webgpu',
  '--hide-scrollbars',
  '--window-size=1120,1200',
  'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] })

let ws
try {
  const wsUrl = await new Promise((resolveP, rejectP) => {
    let stderr = ''
    const timer = setTimeout(() => rejectP(new Error('DevTools timeout:\n' + stderr)), 30000)
    proc.stderr.on('data', chunk => {
      stderr += chunk.toString()
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (m) { clearTimeout(timer); resolveP(m[1]) }
    })
  })

  ws = new WebSocket(wsUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  let sessionId = null
  const pending = new Map()
  let nextId = 1
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id)
      pending.delete(msg.id)
      msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result)
    }
  }
  const send = (method, params = {}) => new Promise((resolveP, rejectP) => {
    const id = nextId++
    pending.set(id, { resolve: resolveP, reject: rejectP })
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
  })

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  sessionId = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1120, height: 1180, deviceScaleFactor: 1.5, mobile: false })
  await send('Page.navigate', { url })

  let booted = false
  for (let i = 0; i < 100; i++) {
    await sleep(200)
    const r = await send('Runtime.evaluate', {
      expression: `document.getElementById('status')?.textContent || ''`,
      returnByValue: true,
    })
    if (String(r.result?.value || '').startsWith('Blood / Wasm')) { booted = true; break }
  }
  if (!booted) throw new Error('Timed out waiting for Blood / Wasm boot')

  // Place one user bid so the shot shows a live contest, then let bots compete briefly.
  await send('Runtime.evaluate', {
    expression: `(() => {
      const b = [...document.querySelectorAll('#access button, #access-overlay button')]
        .find(x => (x.getAttribute('aria-label') || '').startsWith('Bid $'))
      if (b) b.click()
      return true
    })()`,
    returnByValue: true,
  })
  await sleep(4200)
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  await mkdir(dirname(outPath), { recursive: true })
  await writeFile(outPath, Buffer.from(shot.data, 'base64'))
  console.log(`Wrote ${outPath}`)
} finally {
  try { if (ws) ws.close() } catch {}
  try { proc.kill() } catch {}
  if (server) await new Promise(r => server.close(r))
  await rm(userDataDir, { recursive: true, force: true }).catch(() => {})
}
