// End-to-end smoke test of the compiled auction `surface.wasm` through `ui/web`'s real `window.js`.
// Runs in Node (no browser needed) because `window.js` talks only to WebAssembly and typed arrays.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { openWindow } from '../web/window.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const wasmPath = path.join(root, 'web', 'surface.wasm')
const bytes = readFileSync(wasmPath)

const compiled = await WebAssembly.compile(bytes)
const imports = WebAssembly.Module.imports(compiled)
if (imports.length !== 0) {
  throw new Error(`Expected zero Wasm imports, got ${imports.length}: ${JSON.stringify(imports)}`)
}
console.log('PASS: surface.wasm has zero imports')

const ui = await openWindow(bytes, 920, 780, true)
try {
  let frame = ui.step(0)
  if (!frame || frame.quit) throw new Error('Initial frame quit')
  if (frame.count <= 0 || frame.runs.length === 0) throw new Error('Initial frame drew nothing')
  console.log(`PASS: initial frame drew ${frame.count} quads, ${frame.runs.length} text runs, ${frame.controls.length} controls`)
  console.log(`INFO: initial wakeup = ${JSON.stringify(frame.wakeup)}`)
  if (frame.wakeup.kind === 'idle') {
    throw new Error('Expected timer to be armed automatically on first frame (wakeup not idle)')
  }

  const allNames = f => f.controls.map(c => c.name).join(' | ')
  const textBlob = f => f.runs.map(r => r.text).join(' ')

  const findControl = (f, pred) => f.controls.find(pred)
  const bidBtn = findControl(frame, c => c.name.startsWith('Bid $'))
  if (!bidBtn) throw new Error(`No bid button found. Controls: ${allNames(frame)}`)
  console.log(`PASS: found user bid button "${bidBtn.name}"`)

  // Press user bid button via accessibility action (kind 17 = EV_A11Y_ACTION, mods 1 = A11Y_ACT_PRESS).
  const press = (f, ctrl) => {
    const id = typeof ctrl.id === 'bigint' ? ctrl.id : BigInt(ctrl.id)
    return ui.step(f.lastNow ?? 0, 17, 1, Number(id & 0xffffffffn), Number(id >> 32n))
  }

  let nowMs = 0
  let f = frame
  const stepAt = ms => {
    nowMs = ms
    f = ui.step(ms, 0)
    return f
  }

  // Step 100ms forward then press bid.
  stepAt(100)
  const b1 = findControl(f, c => c.name.startsWith('Bid $'))
  const id1 = b1.id
  f = ui.step(100, 17, 1, Number(id1 & 0xffffffffn), Number(id1 >> 32n))
  const blob1 = textBlob(f)
  if (!blob1.includes('You bid $100')) {
    throw new Error(`Expected user opening bid of $100 to be recorded; banner text runs: ${blob1}`)
  }
  console.log('PASS: user bid button click placed opening bid of $100 through core rules')

  // Run simulated time forward following host wakeup schedule, letting bots compete to close.
  let sawBotBid = false
  let sawClosed = false
  let sawClosedWithWinner = false
  let lateBidButtonWhileClosed = false
  let maxPrice = 100
  let ticks = 0
  const readCountdownSec = f => {
    const t = f.runs.map(r => r.text).find(s => /^\d+:\d+\.\d$|^\d+\.\d+s$/.test(s))
    if (!t) return null
    if (t.endsWith('s')) return Number(t.slice(0, -1))
    const [m, rest] = t.split(':')
    return Number(m) * 60 + Number(rest)
  }
  let prevRem = readCountdownSec(f)
  let sawExtension = false
  for (let i = 0; i < 20000; i++) {
    let dtMs = 200
    if (f.wakeup.kind === 'now') dtMs = 16
    else if (f.wakeup.kind === 'at') {
      const dueMs = f.wakeup.deadline
      dtMs = Math.max(0, Math.min(200, dueMs - nowMs))
    }
    nowMs += dtMs
    ticks++
    f = ui.step(nowMs, 0)
    const blob = textBlob(f)
    if (/Bot (Ada|Grace|Alan) bid/.test(blob)) sawBotBid = true
    const remSec = readCountdownSec(f)
    if (remSec !== null && prevRem !== null && remSec > prevRem + 5) {
      sawExtension = true
    }
    if (remSec !== null) prevRem = remSec
    const priceMatch = blob.match(/\$(\d+)/g)
    if (priceMatch) {
      for (const p of priceMatch) {
        const v = Number(p.slice(1))
        if (v > maxPrice && v < 100000) maxPrice = v
      }
    }
    if (blob.includes('CLOSED')) {
      if (findControl(f, c => c.name.startsWith('Bid $'))) lateBidButtonWhileClosed = true
      sawClosed = true
      if (blob.includes('Winner:')) sawClosedWithWinner = true
      console.log(`INFO: auction closed at simulated t=${(nowMs / 1000).toFixed(1)}s after ${ticks} steps, sawExtension=${sawExtension}`)
      console.log(`INFO: final banner: ${blob.slice(blob.indexOf('Bidding closed'), blob.indexOf('SIMULATED BIDDERS'))}`)
      break
    }
  }

  if (!sawBotBid) throw new Error('Simulated bidders never placed a bid during simulation')
  console.log(`PASS: simulated bidders placed bids (observed max $ figure ${maxPrice})`)
  if (!sawClosed) throw new Error(`Auction did not close within simulated horizon: nowMs=${nowMs} wakeup=${JSON.stringify(f.wakeup)} blob=${textBlob(f)}`)
  if (!sawClosedWithWinner) throw new Error('Closed auction did not report a winner despite accepted bids')
  if (lateBidButtonWhileClosed) throw new Error('Bid button still rendered after close')
  console.log('PASS: closed auction shows single winner and renders no bid buttons')

  if (!sawExtension) throw new Error('Expected at least one anti-snipe extension during final-window bidding')
  console.log('PASS: anti-snipe 30s extension observed in countdown/banner')

  // After close, timer chain should stop (idle wakeup) unless host still animates.
  if (f.wakeup.kind !== 'idle') console.log(`INFO: post-close wakeup = ${JSON.stringify(f.wakeup)}`)

  // Late frames past close must keep it closed (and render no bid buttons).
  for (let k = 1; k <= 10; k++) {
    f = ui.step(nowMs + k * 5000, 0)
  }
  if (!textBlob(f).includes('CLOSED')) throw new Error('Auction reopened itself without restart')
  if (findControl(f, c => c.name.startsWith('Bid $'))) throw new Error('Late bid button appeared after close')
  console.log('PASS: auction stays latched closed on later frames')

  // Restart via the Restart lot button.
  const restart = findControl(f, c => c.name === 'Restart lot')
  if (!restart) throw new Error('Restart lot button not found')
  const rid = restart.id
  f = ui.step(nowMs + 3000, 17, 1, Number(rid & 0xffffffffn), Number(rid >> 32n))
  if (!textBlob(f).includes('LIVE') && !textBlob(f).includes('FINAL 30s')) {
    throw new Error('Restart did not reopen auction into live state')
  }
  console.log('PASS: Restart lot reopens a fresh live auction')

  ui.close()
} catch (err) {
  try { ui.close() } catch {}
  throw err
}
