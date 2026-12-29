# Red Auction — Live Auction in Blood (`pkg/ui` + `ui.web`)

![Live auction UI running in Chrome via ui.web and WebGPU](docs/screenshot.png)

A browser live-auction app written in [Blood](https://github.com/anomalyco/blood) (`v0.0.25`) using `pkg/ui` rendered in the browser through `ui.web` (`host.js` / `window.js` / `render.js` driving `web/surface.wasm`).

- **One item**: *1968 Diver Chronograph* (Lot 1).
- **Bidders**: you (`BidderId` 1, via the bid buttons) plus **3 simulated bidders** (Bot Alan, Bot Bea, Bot Cy — raw ids 2–4) with independent price caps and randomized patience (`auction/sim.blood`).
- **Minimum increment**: opening ask `$100`, minimum increment `$25` (refinement-typed `Increment`); the UI also offers a `+2 steps` button.
- **Countdown**: 90-second initial lot duration with a live countdown.
- **30-second anti-snipe extension**: any accepted bid placed with `<= 30s` remaining pushes close out to at least `now + 30s` (`ends_at_ns = max(ends_at_ns, now_ns + 30s)`).
- **Separation of concerns**: auction rules and bot policy never import `ui` and never read the wall clock directly; they live in pure/domain modules and are driven by both the UI and the test/model-check suites.

---

## Open in the browser

A local static server is already running in the background on this machine:

**http://127.0.0.1:8080/**

To restart it later (from `C:\Dev\red-auction`):

```powershell
node .\scripts\serve.mjs --port 8080 --host 127.0.0.1

# To refresh docs/screenshot.png from the running local server:
node .\scripts\screenshot.mjs http://127.0.0.1:8080/ docs/screenshot.png
```

The page boots `surface.wasm` with **zero Wasm imports**, renders through `ui.web`'s `host.js`/`window.js` (WebGPU via `ui.wgsl`, with Canvas 2D fallback in `render.js`), arms its own `cmds.after(200ms, Msg.Tick)` timer loop, runs simulated bidders, extends close on late bids, latches closed, stops timers when closed, shows the single winner (or "No bids"), hides all bid buttons after close, and offers **Restart lot** to open a fresh lot.

---

## Architecture and file map

```text
C:\Dev\red-auction
├── workspace.blood              # workspace members: ["auction"]
├── package.lock                 # pinned ui / ui.web / verify sources
├── blood-lint.json              # allow large_copy_struct for Copy model/UI state
├── auction/                     # Blood package (entry: auction.frame)
│   ├── package.blood            # deps: ui (allow_ffi, allow_callbacks), ui.web; test_deps: verify
│   ├── core.blood               # DOMAIN ONLY: refinements, Config, Auction, rules, Clock effects, FrameClock
│   ├── sim.blood                # DOMAIN ONLY: simulated bidder policy (pure: sim_offer(a, slot, now, roll))
│   ├── ui.blood                 # UI layer: Msg, Model, update/on (Clock via FrameClock), draw (ui.View)
│   ├── frame.blood              # Wasm FFI exports (open/step/edit/read/close_surface) + timer bootstrap
│   ├── core_tests.blood         # unit tests + std.sys.Clock.Test effect-injection test
│   ├── property_tests.blood     # 4 verify.property tests over std.Tape (1000 trials each)
│   ├── model_tests.blood        # exhaustive verify.Model check + mutation gates
│   └── ui_tests.blood           # hostless ui.web.Surface tests (events, timers, accessibility controls)
├── web/
│   ├── index.html               # page shell with required ui.web mount points (#surface, #access, ...)
│   ├── surface.wasm             # compiled Blood cdylib (wasm32-unknown-unknown)
│   ├── abi.js, trap.js, host.js, window.js, render.js, editor.js, ui.wgsl
│   │                            # host runtime from ui.web (render.js + shaders.wgsl.inc from pkg/ui)
└── scripts/
    ├── dev-env.ps1              # dot-sourceable PATH / BLOOD_CC / LIB / INCLUDE setup for Windows
    ├── setup-msvc-headers.ps1   # non-admin bootstrap of missing MSVC CRT headers (SHA-256 verified)
    ├── test.ps1                 # native blood test + VM pure blood test + blood lint
    ├── build-web.ps1            # builds web/surface.wasm and runs scripts/wasm-smoke.mjs
    ├── wasm-smoke.mjs           # drives surface.wasm through the real web/window.js in Node
    ├── browser-smoke.mjs        # drives the app in real headless Chrome/Edge over HTTP (WebGPU)
    └── serve.mjs                # zero-dependency static HTTP server for web/
```

### 1. Refinement types (`auction/core.blood`)

```blood
pub type Bid = u64 where self > 0
pub type Increment = u64 where self > 0
pub type BidderId = u64 where self > 0
```

- Raw `u64` amounts from untrusted callers cross the boundary through `Bid.check(raw)` (`Option<Bid>`) and `BidderId.check(raw)`; `0` is unrepresentable as a `Bid` or `BidderId`.
- `place_bid_at` and `place_bid_now` take `amount: Bid` and `bidder: BidderId` — callers cannot even call them with an unvalidated raw integer without refining first.
- `try_bid_at` / `place_bid` accept raw `u64` and validate refinement first, returning `.Rejected(.InvalidAmount)` for `0` or overflowing values.
- Inside `Auction` and `Config`, fields are stored as plain `u64` (`high_bid == 0` and `high_bidder == 0` mean "no bids yet"). This keeps `Auction` `Copy + std.Eq + std.Hash` so `verify.Model` can hash states and explore exhaustively. Every invariant-bearing entry point re-checks through the refinement constructors.

### 2. Clock injected as an effect (`std.sys.Clock`)

Core exposes effectful functions that declare `needs { std.sys.Clock }` and call `std.sys.Clock.now()`:

- `place_bid(a, bidder, raw_amount, cfg) needs { std.sys.Clock }`
- `place_bid_now(a, bidder: BidderId, amount: Bid, cfg) needs { std.sys.Clock }`
- `tick(a) -> Auction needs { std.sys.Clock }`
- `winner_now(a) -> Option<BidderId> needs { std.sys.Clock }`

They delegate to pure `*_at(..., now_ns: u64)` transitions, so pure tests, `std.Tape` property tests, and the exhaustive model checker pass explicit timestamps without needing a clock runtime.

Effect providers used in tests and UI:

- **`std.sys.Clock.Test` / `std.sys.Clock.Fixed`** (`core_tests.blood`): `test` wires the test clock layer and calls `std.sys.Clock.advance(...)` and `sleep(...)` to prove `place_bid` and `tick` read the injected clock.
- **`FrameClock(at_ns)`** (`core.blood`): a custom `std.sys.Clock` layer pinned to the current frame's `now_ns`. `ui.blood`'s `on(mut m, msg, cmds)` runs inside `provide { FrameClock(m.now_ns) } { update(...) }`, so button clicks, bot bids, and timer `Tick` messages all run the **effectful** core API while keeping `surface.wasm` at **zero Wasm imports** (required by `ui.web`'s `window.js`).
- Timer wakeups are scheduled from the domain-driven `update` via `cmds.after(std.time.millis(200), Msg.Tick)` and only rescheduled while the auction is live (`is_live`), so timers stop after close.

### 3. Rules summary (`place_bid_at`, `core.blood:139`)

1. Closed check first (`a.closed || now_ns >= a.ends_at_ns`): `sync_at` latches `closed = true` and returns `.Rejected(.AfterClose)` without touching price, leader, or bid count.
2. Already leading (`high_bidder == bidder`): `.Rejected(.AlreadyLeading)`.
3. Price floor: `opening` when there are no bids, otherwise `high_bid + increment` (checked with `std.u64.checked_add`, overflow rejected as `.Rejected(.Overflow)`). Below floor: `.Rejected(.BelowOpening)` / `.Rejected(.BelowIncrement)`.
4. Accepted bid: updates `high_bid`, `high_bidder`, increments `bid_count`, records `last_accept_ns` / `last_accept_deadline_ns`, and if `remaining_ns <= WINDOW_NS` (30s) sets `ends_at_ns = max(ends_at_ns, now_ns + EXTENSION_NS)`.
5. Winner (`winner(a, now_ns)`): `Option<BidderId>` that is `.Some(w)` **iff** closed and `high_bidder > 0`; derived from the single `high_bidder` slot, which never changes once closed.

---

## Verification

Run everything from `C:\Dev\red-auction` in PowerShell:

```powershell
# All native tests (13/13), pure VM tests (10/10), and blood lint (0 findings)
.\scripts\test.ps1

# Build browser Wasm and run the Node end-to-end test through real web/window.js
.\scripts\build-web.ps1

# Run the app in real headless Chrome/Edge over HTTP and test bid -> close -> restart
node .\scripts\browser-smoke.mjs
```

Or invoke `blood` directly (after `. .\scripts\dev-env.ps1`, from `C:\Dev\red-auction\auction`):

```powershell
blood test                                  # 13 passed, 0 failed (native)
blood test --engine vm --skip-tag host       # 10 passed, 0 failed (pure tests on VM)
blood lint                                  # ok: 0 lint findings (also clean from repo root)
blood build auction --cdylib --target wasm32-unknown-unknown -o ..\web\surface.wasm
```

`@tag("host")` marks the 3 tests that need host services (`ui` C backend / `std.sys.Clock.Test` host wiring) so `--engine vm` skips them instead of refusing them.

### What is proven and tested

| Suite | File | What it covers |
|---|---|---|
| Unit + clock effect | `core_tests.blood` | `Bid`/`Increment`/`BidderId` reject `0`; opening ask, min increment, already-leading; 30s extension boundary (`remaining == 30s` extends, `30s + 1ns` does not); rejection at/after close and `closed` latch; winner exists iff closed with bids and never changes; `std.sys.Clock.Test` + `sleep`/`advance` driving `place_bid`, `tick`, `winner_now`. |
| Property tests (`verify.property` + `std.Tape`) | `property_tests.blood` | 4 properties × 1,000 random tape-driven trials (shrunk on failure): (1) no bid accepted at/after close and rejections never mutate price/leader/count; (2) accepted bids raise price by ≥ `increment` and obey the exact 30s extension formula; (3) at most one winner and a closed auction's winner never changes; (4) simulated bidder policy never violates refinement, personal cap, minimum increment, already-leading, or live-window rules. |
| Exhaustive model check (`verify.Model`, `verify.spec`, `explore`, `.assert_proved()`) | `model_tests.blood` | Finite `MAct` alphabet (`Advance` +20s up to 10 steps, `Sync`, 8 fixed `(bidder, amount)` bid pairs across 3 bidders). `AuctionModel` implements `step` and `check`. Explores **all 2,471 reachable states** (`is_exhausted() == true`) via `verify.spec(...).explore(...)` and independently asserts `.try_explore(...).verdict.assert_proved()`. Invariants proved: `no_bid_after_close` (`accepted_after_close == 0`), `at_most_one_winner` (winner never changes once locked after close, never missing when `bid_count > 0` and closed, never present when `bid_count == 0` and closed), `price_monotonic` (price never drops). Non-vacuity assertions confirm reachable states with closed+winner, extended deadlines, and rejected late-bid attempts exist. |
| Mutation gates | `model_tests.blood` | `verify.assert_all_break([verify.breaks(...)])` confirms the checker **catches** two planted bugs (`AcceptAfterCloseBug`, `WinnerFlipBug`) and attributes each to its exact `op` / invariant `kind`. |
| UI surface tests | `ui_tests.blood` | Hostless `ui.web.Surface` steps real `EV_A11Y_ACTION` presses and `EV_TICK` timers: bidding, already-leading rejection, restart, natural close stopping timers, old `bid1` press after close doing nothing, bid controls (`"Bid $..."`) present before close and absent after close, `"CLOSED"` and `"Winner:"` in rendered text. |
| Wasm + browser E2E | `scripts/wasm-smoke.mjs`, `scripts/browser-smoke.mjs` | `wasm-smoke.mjs` runs `surface.wasm` through the unmodified `web/window.js` (zero imports, timer auto-arm, real button clicks, bot bids, observed anti-snipe extension to `t=136.1s`, single winner, no bid controls after close, latched close, restart). `browser-smoke.mjs` runs headless Chrome with WebGPU over HTTP: boots `Blood / Wasm / WebGPU`, renders `"Bid $100"` etc., clicks the real HTML button, advances the clock until close removes bid buttons, restarts via `"Restart lot"`, and asserts **zero** console or runtime errors. |

---

## Windows / toolchain setup (how this machine was made to work)

- Blood `v0.0.25` is installed at `%USERPROFILE%\.blood`. Reference sources for `std` and docs were read from a checkout of tag `v0.0.25` at `C:\Dev\blood-src`. Package deps `ui`, `ui.web`, and `verify` resolve from GitHub into `%LOCALAPPDATA%\blood\cache\v1\pkgs\<hash>` (pinned in `package.lock`).
- LLVM/clang is at `C:\Program Files\LLVM\bin`; `dev-env.ps1` puts it on `PATH` and sets `BLOOD_CC` to `clang.exe`.
- Native linking needs `LIB` pointing at `...\MSVC\14.44.35207\lib\onecore\x64` (this machine has `lib\onecore\x64`, **not** `lib\x64`) plus Windows SDK `um\x64` and `ucrt\x64`, and `INCLUDE` pointing at the MSVC headers + SDK `ucrt`, `um`, `shared`, `winrt`.
- This machine's Visual Studio 2022 Community toolset had `bin` and `lib` but **no `include` directory** (`vcruntime.h` missing), and the shell is non-elevated (`IsAdmin = False`). `scripts\setup-msvc-headers.ps1` fixes this without admin rights by downloading Microsoft's official `Microsoft.VC.14.44.17.14.CRT.Headers.base.vsix` package, verifying its pinned SHA-256 (`852382a9…4ece5`), and extracting `include/` to `%USERPROFILE%\.msvc-crt`. `scripts\dev-env.ps1` runs it automatically if `vcruntime.h` is missing and sets `INCLUDE`/`LIB` accordingly.

---

## Obstacles in Blood (language, docs, tooling, libraries) that got in the way

Everything below was hit while building this project on Windows. Grouped by area, roughly in the order encountered.

### A. Installer and toolchain setup on Windows

1. **`install.ps1` download stalled at 0 bytes.**
   Running the official installer script hung with a 0-byte partial download. Downloading the release archive directly with `curl.exe -L` worked immediately.
2. **Installer archive filename must match `SHA256SUMS.txt` basename.**
   When verifying or re-running installer logic against a manually downloaded archive, the checksum lookup matches by basename, so renaming the downloaded zip/tarball breaks verification unless named exactly as listed in `SHA256SUMS.txt`.
3. **Clang / `lld-link` detection and native `LIB`/`INCLUDE` probing fail out of the box here.**
   - Installer warned about clang/lld-link on PATH. LLVM existed at `C:\Program Files\LLVM\bin` (not on default PATH), and `blood` needed `BLOOD_CC` set explicitly to `clang.exe`.
   - Blood's native auto-probe failed to find usable MSVC `LIB`/`INCLUDE` because `lib\x64` does not exist in this VS layout (only `lib\onecore\x64`) and MSVC headers were absent altogether. Explicit `LIB` and `INCLUDE` environment variables were required for every native `blood test` / `blood build`.
4. **MSVC `include\` missing, non-admin user, and `ui` compiles C on every native test.**
   - VS Community `14.44.35207` had `bin\` and `lib\onecore\x64\` (`msvcrt.lib`, `vcruntime.lib`, `legacy_stdio_definitions.lib`) but **no `include\`**; the installed BuildTools instance had no MSVC toolset; `IsAdmin=False` prevented installing components normally.
   - Because `ui` has C sources (`win/d3d12_win.c` etc.), even `blood test` for pure/domain code compiles C and fails with `fatal error: 'vcruntime.h' file not found` (`math.h` -> `corecrt.h` -> `vcruntime.h`) unless CRT headers are provided.
   - Worked around without admin by resolving the official VS manifest (`https://aka.ms/vs/17/release/channel` -> `channelItems` manifest payload -> `Microsoft.VC.14.44.17.14.CRT.Headers.base`) and extracting `Contents/VC/Tools/MSVC/14.44.35207/include/` to `%USERPROFILE%\.msvc-crt`. This should not be a rite of passage to run unit tests.
5. **Docs/source split between install dir, `C:\Dev\blood-src`, and `%LOCALAPPDATA%\blood\cache`.**
   - `std` lives in the repo/install, while resolved deps `ui`, `ui.web`, and `verify` live under `%LOCALAPPDATA%\blood\cache\v1\pkgs\<sha256>\...`. Looking in `C:\Dev\blood-src\pkg` for the exact compiled version of `ui.web` or `verify` finds a different revision than the one `package.lock` compiles against.
   - Methods are declared with receiver-qualified syntax like `pub fn Surface.step_with` and `fn Scene.step_with`, so grepping for `fn step_with` misses them unless you grep `fn .*step_with` or `Surface\.step_with`.

### B. `ui`, `ui.web`, and browser/Wasm host integration

6. **`Dep` for `ui` requires non-obvious `allow_ffi` and `allow_callbacks` flags.**
   Adding `Dep { name: "ui", source: .Blood }` is rejected until you write:
   `Dep { name: "ui", source: .Blood, allow_ffi: true, allow_callbacks: ["blood_ui_live_relayout_cb"] }`.
   You only discover the exact callback symbol string by reading `ui`'s sources or compiler error text — it is not mentioned in a quick-start `ui` snippet. Also the package needs `ffi: Ffi { symbols: ["open_surface", ...] }` for Wasm exports.

7. **`window.js` rejects ALL Wasm imports, and `Clock.Live` fails to link on Wasm — directly conflicting with Clock-effect docs.**
   - `std.sys.Clock` guidance points toward `std.sys.Clock.Live` or a `shareable extern service` backed by Wasm imports. In `ui.web`, `window.js` instantiates Wasm with `{}` imports and throws `'Unexpected imports'` if the module imports *anything*.
   - `std.sys.Clock.Live` also fails to link for `wasm32-unknown-unknown` (references WASI `__wasi_clock_time_get`).
   - Result: the idiomatic "inject `Clock.Live` on live targets" pattern is unusable inside `ui.web`'s browser sandbox. We had to bridge the frame's `now_ns` through a custom layer `FrameClock(at_ns): std.sys.Clock` via `provide` so that effectful core functions work with zero Wasm imports.

8. **`ui.web.Surface` has no public timer/message injection API and `Surface.win` is package-private — bootstrapping timers from Wasm needs a hidden button press.**
   - `Surface.win` is internal to `ui.web`. `Surface` exposes `step` / `step_with`, `copy_controls`, etc., but no public method to enqueue a `Msg` or schedule `cmds.after` directly from the host.
   - Consequence: on page load no `on` callback has run yet, so no `cmds.after` timer is scheduled — the auction would sit completely static until the user clicks something. Even `frame.blood` has to render an initial frame and then synthesize an `EV_A11Y_ACTION` press on a widget key (`footer_bar/nudge`, an automation/nudge button) to trigger the first `on` and arm the timer chain.
   - Related: `EV_A11Y_ACTION` on the very first frame (before an initial plain frame commits layout) cannot find the widget — `m.timer_armed` stays `false`. You must step one plain `kind=0` frame before pressing any key by widget id.

9. **`step_with` / `draw` caching trap: advancing `now_ns` without an armed timer or event leaves stale controls on screen.**
   - `Surface.step_with` passes `draw` to `Scene.step_with`, which only calls `draw` when `STEP_FLAG_NEED_DRAW` is set (i.e. an event ran or `on` dispatched a message or animation demands redraw).
   - In tests we originally jumped `now_ns` past `ends_at_ns` with `kind=0` and no armed timer: no `on` ran, `draw` never re-ran, and `s.controls` still reported live `"Bid $..."` buttons from the pre-jump frame even though `is_closed` was already true.
   - In a real browser this is masked because `host.js` arms timers, but hostless `Surface` tests and any custom host driving `now_ns` must know that `Model.now_ns` and `draw` are not automatically synchronized without a redraw trigger.

10. **`ui` host event `kind` for timer wakeups is `0` (`EV_TICK` is `1`), and `Surface` prefers animation frames.**
    - In `web/host.js` the timer callback calls `send()` with default `type = 0`, while `ui.engine.EV_TICK` is `1u32`. Stepping with `kind=1` (`EV_TICK`) vs `kind=0` takes different dispatch paths in `route_event_tick_with` / `dispatch_host_event` (`snap.dispatch` is false for `kind == EV_TICK && now_ns < prev_now_ns`).
    - `ui` animations also keep scheduling frames after state changes unless you call `surf.win.prefer(.Instant)` in tests; without `.Instant`, hostless tests see extra intermediate frames and timer behavior is harder to reason about.

11. **Shaders file naming: `ui.wgsl` does not exist by that name in the repo.**
    - `render.js` fetches `new URL('ui.wgsl', import.meta.url)`, but `pkg/ui` stores shaders in platform includes such as `pkg/ui/linux/shaders.wgsl.inc` (copied/renamed to `ui.wgsl` by `ui-preview/build.sh`). You have to hunt through `ui-preview` build scripts to find where `ui.wgsl` comes from.

### C. Effects, `provide`, and testing lanes

12. **`provide { ConcreteLayer }` is only allowed in `main` and `test` bodies.**
    - Trying to write `provide { std.sys.SystemStdio } { ... }` inside a normal helper function (e.g. to print a debug line inside `draw`) is rejected at check time with `rejected service_wiring: cannot provide layer ... in a non-entry function without holding its service`, and `ui.draw` cannot declare `needs` if passed to `step_with`'s non-`needs` `draw` callback type.
    - Similarly, `ui.web.Surface.step_with`'s `draw` and `on` callback types have **no `needs` clause**, so an effectful `on` cannot just declare `needs { std.sys.Clock }` — you must open `provide { FrameClock(m.now_ns) }` *inside* the callback body. This is workable once understood, but the docs never show how to call `needs { ... }` domain code from `ui.App.on`.

13. **`blood test --engine vm` refuses host-effect tests with exit code 2 (and `refused` > 0 fails the run).**
    - Tests touching `ui` `Surface` or certain `Clock` test layers fail under `--engine vm` with `host effects require native execution`, incrementing `refused`, and `blood test` exits non-zero (`2`).
    - Fix: tag them `@tag("host")` and run `blood test --engine vm --skip-tag host`. The flag combination `--skip-tag` is not prominent in the main testing table (`docs/guide/testing.md` lists `@tag` but the table mainly emphasizes that Tape/fibers need `vm`, which suggests `vm` is a strict superset when it is actually a *different* runtime with refusals).

14. **`let mut` is removed and `mut` parameters go before the name.**
    - `let mut x = ...` is a syntax error (`let` bindings are mutable by default — fine, but muscle memory from Rust fails).
    - Writing `t: mut std.Tape` is also a syntax error: `mut` must precede the parameter name (`mut t: std.Tape`). This bites immediately when writing `verify.property` closures that draw from `std.Tape` or pass `std.Tape` into helper functions.

15. **`std.u64.checked_add` raises `std.Overflow` failure instead of returning `Option<u64>`.**
    - Naming suggests Rust's `checked_add() -> Option<u64>`, but in Blood it is a fallible operation raising `std.Overflow` (needs `fails` handling or `catch`), whereas `saturating_add` is total. Easy to write code that doesn't typecheck or unexpectedly propagates a failure.

16. **`.checked_add` / arithmetic pitfalls in model-check state space and `Copy` derives.**
    - Model-check states must implement `std.Eq + std.Hash` and work well as `Copy`. Any struct holding a `String` or non-`Copy` field can't be `@derive(Copy)` and blows up hashing/exploration ergonomics. `BidResult` and `Model` triggered `lint[large_copy_struct]` (>64 bytes) advice; silencing it cleanly required placing `blood-lint.json` with `{"allow": ["large_copy_struct"]}` at **both** workspace root and package root because `blood lint` run from `auction/` uses the package directory as its manifest/config root while `blood lint` from root reads root config.

### D. Refinement types and traits/stdlib ergonomics

17. **Refinement types do not implement `std.Eq`, `std.Hash`, or `std.Show`, and have no `.to_u64()`.**
    - `type Bid = u64 where self > 0` gives you `.check(raw)` / `Bid(x)` and implicit unwrapping to `u64` in a typed `let x: u64 = b` binding, **but**:
      - `b.to_u64()` does not exist (compile error); you must write `let x: u64 = b` first.
      - `format`/string interpolation `"${b}"` fails because refinements lack `std.Show`.
      - Putting `Bid` inside a `@derive(Copy, std.Eq, std.Hash)` struct fails trait bounds.
      - `Option<BidderId>` does **not** support `==` (`Option<Refinement>` has no `Eq`), so `winner(...) == Option.None` fails to compile — you must pattern-match (`match` / `is Option.None`) or unwrap to raw `u64` first.
    - Net effect: code is full of `let who: u64 = bidder` boilerplate and helper `winner_raw` functions just to compare or print ids and amounts.

18. **`verify.property` runs inside `test` blocks and shrinking exposes assertion-precedence assumptions.**
    - `verify.property(.{ name: ..., trials: 1000 }, { mut t => ... })` works nicely with `t.uint_span(lo, hi)`, and failed properties print a `--replay` token plus shrink draws (nice!). But note `assert` failures themselves don't print local variable values — to debug an `assert` failure you must write via `std.sys.Stdio.write_out` inside `provide { std.sys.SystemStdio }` in the `test` and pass `--show-output`.
    - (Example of domain/test interplay: our raw-`u64` wrapper `try_bid_at` checks `Bid`/`BidderId` refinement before close and returns `InvalidAmount` for `0` even after close — which is fine for safety, but tests asserting exact rejection *reason* at close must account for validation order.)

### E. Strings, I/O, CLI, and language rough edges

19. **`$$` consumes BOTH dollar characters — literal `$` before `${x}` silently breaks.**
    - To render `"$125"` with interpolation we naturally wrote `"$$${next_min}"` or `"$${next_min}"`. In Blood interpolation, `$$` is an escape that consumes **two** `$` characters to produce one literal `$`, so `"$${next_min}"` produces the literal text `${next_min}` (swallowing the variable!). You must write `"$$${next_min}"` (three dollar signs) for `$` followed by an interpolation. It compiles cleanly and only fails by printing garbage at runtime.

20. **No `std.io.println` — printing to stdout requires `provide { std.sys.SystemStdio }` and `--show-output`.**
    - Simple debugging via `println` is not available (`std.io.println` does not exist). Writing output uses `std.sys.Stdio.write_out(...) ?` which `fails { std.sys.IoError }` and needs `std.sys.SystemStdio` provided at `main`/`test`, and `blood test` swallows `write_out` output unless you pass `--show-output` (or it is cached away on cached test passes).

21. **CLI papercuts (`blood map --sig`, zero-test/workspace runs, docs table).**
    - `blood map --sig` rejects comma-separated patterns.
    - `blood test` with a `workspace.blood` whose `members` is empty (or a `-k` filter matching zero tests) exits non-zero with `refused=1` / `listed=0 picked=0`, making early bring-up look like a failing build. Test discovery runs in `scope=workspace` from the package directory (`query-v2 test scope=workspace`).
    - `docs/guide/testing.md` shows `(seed: u64, mut t: std.Tape)` for tape-driven tests and mentions `verify` only sparsely; details of `verify.property` options (`trials`), `verify.spec(...).explore` vs `.try_explore(...).verdict.assert_proved()`, `FailureId.invariant` / `verify.breaks`, and `states_len()` / `is_exhausted()` had to be learned by reading `pkg/verify` sources in the package cache rather than docs.
    - Struct fields are public by default ("for now", per language notes) and `pub` is optional on fields — surprising when coming from languages where struct fields default to private, and relevant when designing domain types with internal invariants.
