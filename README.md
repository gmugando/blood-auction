# Red Auction — Live Auction in Blood (`pkg/ui` + `ui.web`)

**Live demo (GitHub Pages):** [https://gmugando.github.io/blood-auction/](https://gmugando.github.io/blood-auction/) — hosted free on GitHub Pages from the `gh-pages` branch (open in Chrome or Edge with WebGPU). Republish updates with `.\scripts\deploy-pages.ps1`.

![Live auction UI running in Chrome via ui.web and WebGPU](docs/screenshot.png)

A browser live-auction app written in [Blood](https://github.com/anomalyco/blood) (`v0.0.25`) using `pkg/ui`, rendered in the browser through `ui.web` (`host.js` / `window.js` / `render.js` driving `web/surface.wasm`, with zero Wasm imports).

- **One item**: *1968 Diver Chronograph* (Lot 1).
- **Bidders**: you (`BidderId` 1, via the bid buttons) plus **3 simulated bidders** — **`Bot Ada`** (id 2), **`Bot Grace`** (id 3), and **`Bot Alan`** (id 4) — each with its own valuation cap and randomized patience (`auction/sim.blood`). Their caps are **never shown in the UI**, so they can't be gamed.
- **Minimum increment & opening ask**: `$100` opening ask, `$25` minimum increment (refinement-typed `Bid` and `Increment`); UI also offers a `+2 steps` button for `min_next + 2 * increment`.
- **Countdown**: 90-second initial lot duration with a live countdown.
- **Anti-snipe close top-up (30-second final window)**:
  - An accepted bid placed with **less than 30s remaining** (`0 < remaining_ns < 30s`) tops the close deadline up to `now + 30s` (`ends_at_ns = max(ends_at_ns, now_ns + 30s)`), setting `extended = true`.
  - An accepted bid placed with **exactly 30s remaining** (`now_ns + 30s == ends_at_ns`) leaves the deadline **unchanged** and sets `extended = false` (the close is already 30s away).
  - A bid with **more than 30s remaining** also leaves the deadline unchanged (`extended = false`).
  - This is a **top-up (`max`) to `now + 30s`**, **never** `ends_at + 30s` addition: the deadline never moves past 30s from the bid and never moves backward.
  - The auction is closed when `closed` is latched **or `now_ns >= ends_at_ns`**. A bid placed at exact `now_ns == ends_at_ns` is rejected (`AfterClose`) and latches `closed = true`.
- **Separation of concerns**: `core.blood` and `sim.blood` never import `ui` and never read a wall clock directly. Pure `*_at` transitions take `now_ns` explicitly; effectful entry points declare `needs { std.sys.Clock }`. All UI, timers, and host integration live in `auction/ui.blood` (`namespace auction.ui`) and `auction/frame.blood`.

Further reading in this repo:
- [`OBSTACLES.md`](OBSTACLES.md) — language, docs, tooling, and library obstacles encountered in Blood (including `ui.web`, effects, refinements, and `verify`).
- [`LICENSE`](LICENSE) and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) — MIT license and third-party notices for vendored `web/` runtime files and Blood packages (Copyright (c) 2026 Anomaly).

---

## Run in the browser

The compiled `web/surface.wasm` is committed, so cloning and serving `web/` is all you need to try the app (requires Node.js and a browser with WebGPU, or Canvas 2D fallback):

```powershell
node .\scripts\serve.mjs --port 8080 --host 127.0.0.1
```

Open **http://127.0.0.1:8080/** in Chrome or Edge.

On load the app boots `surface.wasm`, renders its first frame, delivers an internal `Msg.Start` directly to `on` via `ui.dispatch_with` (no automation/nudge button, no fake widget press), arms a 200ms `cmds.after(Msg.Tick)` timer loop while live, runs Bot Ada / Bot Grace / Bot Alan, applies the exact close top-up rule, latches closed at `now >= ends_at`, stops timers after close, shows the single winner (or "No bids"), removes all bid buttons once closed, and offers **Restart lot** to open a fresh lot.

### GitHub Pages hosting (free)

The live site is hosted free on **GitHub Pages** because the repository is public, using **Deploy from a branch** (`gh-pages` branch, `/` root):

- **URL:** https://gmugando.github.io/blood-auction/ (HTTPS is enforced automatically, which WebGPU requires outside `localhost`; all asset URLs in `web/` are relative so they work under the `/blood-auction/` path).
- **Publishing updates:** `scripts/deploy-pages.ps1` copies the contents of `web/` to the **root** of the `gh-pages` branch (via git tree objects, without switching your local branch or touching your working tree) and adds `.nojekyll` so Jekyll is skipped.
  ```powershell
  .\scripts\deploy-pages.ps1            # publish current web/
  .\scripts\deploy-pages.ps1 -Rebuild   # rebuild surface.wasm + run Wasm smoke test first, then publish
  ```
- **Testing the live site in headless Chrome:**
  ```powershell
  node .\scripts\browser-smoke.mjs https://gmugando.github.io/blood-auction/
  ```
  (Omit the URL argument to run `browser-smoke.mjs` against a local ephemeral server instead.)

---

## Architecture and file map

```text
blood-auction/
├── workspace.blood              # workspace members: ["auction"]
├── package.lock                 # pinned ui / ui.web / verify sources
├── blood-lint.json              # allow large_copy_struct for Copy model/UI state
├── LICENSE                      # MIT license (includes Blood copyright)
├── THIRD_PARTY_NOTICES.md       # provenance + license notices for web/*.js, ui.wgsl, pkg deps
├── OBSTACLES.md                 # Blood language/docs/tooling/library obstacles log
├── auction/                     # Blood package (entry: auction.frame)
│   ├── package.blood            # deps: ui (allow_ffi, allow_callbacks), ui.web; test_deps: verify
│   ├── core.blood               # DOMAIN: refinements, Config, Auction, rules, Clock effects, FrameClock
│   ├── sim.blood                # DOMAIN: simulated bidder policy (pure sim_offer; hidden caps)
│   ├── ui.blood                 # UI (namespace auction.ui): Msg, Model, update/on, draw (ui.View)
│   ├── frame.blood              # Wasm FFI exports (open/step/edit/read/close_surface) -> step_ui_frame
│   ├── core_tests.blood         # unit tests + std.sys.Clock.Test effect-injection test
│   ├── property_tests.blood     # 4 verify.property tests over std.Tape (1000 trials each)
│   ├── model_tests.blood        # exhaustive verify.Model check + 3 mutation gates
│   └── ui_tests.blood           # update tests + host-tagged ui.web.Surface tests (TOCTOU, meter, close)
├── web/
│   ├── index.html               # page shell with ui.web mount points (#surface, #access, ...)
│   ├── surface.wasm             # compiled Blood cdylib (wasm32-unknown-unknown), zero imports
│   ├── abi.js, trap.js, host.js, window.js, render.js, editor.js, ui.wgsl
│   │                            # vendored from anomalyco/blood (see THIRD_PARTY_NOTICES.md)
└── scripts/
    ├── dev-env.ps1              # dot-sourceable PATH / BLOOD_CC / LIB / INCLUDE setup for Windows
    ├── setup-msvc-headers.ps1   # non-admin bootstrap of missing MSVC CRT headers (SHA-256 verified)
    ├── test.ps1                 # native blood test + VM pure blood test + blood lint
    ├── build-web.ps1            # builds web/surface.wasm and runs scripts/wasm-smoke.mjs
    ├── wasm-smoke.mjs           # drives surface.wasm through the real web/window.js in Node
    ├── browser-smoke.mjs        # drives the app in real headless Chrome/Edge over HTTP (WebGPU)
    ├── screenshot.mjs           # captures docs/screenshot.png using its own ephemeral server
    ├── deploy-pages.ps1         # publishes web/ to the root of the gh-pages branch (GitHub Pages)
    └── serve.mjs                # zero-dependency static HTTP server for web/
```

### 1. Strengthened refinement types and encapsulated domain types (`core.blood`)

```blood
pub type Bid = u64 where self >= 100 && self % 25 == 0
pub type Increment = u64 where self >= 25 && self % 25 == 0
pub type BidderId = u64 where self > 0
```

- `Bid` is not merely `> 0`: a `Bid` value is on the house ladder — at least the `$100` opening ask and an exact multiple of the `$25` base step. Because `opening` (`>= 100`, multiple of `25`), `increment` (multiple of `25`), and `high_bid` (a `Bid`) all share this lattice, `min_next_raw = high + increment` (or `opening`) is **always** itself a valid `Bid`. Off-ladder amounts (`0`, `50`, `124`) are unrepresentable as `Bid`.
- `Config` has all `priv` fields (`opening`, `increment`, `duration_ns`). It is built only by `config_new(opening, increment, duration_ns) -> Option<Config>`, which rejects `opening` off the `Bid` ladder (`Bid.check(opening)`), and `duration_ns == 0`. `default_config()` delegates to `config_new`.
- `Auction` has **all `priv` fields** (`started_at_ns`, `ends_at_ns`, `closed`, `high_bid`, `high_bidder`, `bid_count`, `last_accept_ns`, `last_accept_deadline_ns`).
  - Inside package `auction` (and declaring namespace `auction` for construction), `core.blood` builds and updates `Auction` via `open_at`, `place_bid_at`, `sync_at`, and `winner`.
  - **`ui.blood` lives in `namespace auction.ui`**, outside declaring namespace `auction`, so the compiler **rejects** any `Auction { ... }` literal, struct update (`Auction { ... ..a }`), field assignment, or `mut` borrow of `priv` fields in UI code. UI runs every state change through core transitions. `Config` likewise cannot be struct-built or struct-updated outside `namespace auction`.
  - `Config` and `Auction` both derive `Copy, std.Eq, std.Hash` so `verify.Model` can hash and deduplicate states; bid/bidder entry points enforce refinement via `Bid`/`BidderId` types and `try_bid_at` (`Bid.check` + `BidderId.check`).
  - Read-only getters (`Auction.deadline_ns`, `Auction.high_price`, `Auction.leader_raw`, `Auction.accepted_bids`, `config_opening`, `config_increment`, `config_duration_ns`) serve callers outside package/namespace boundaries.

### 2. Clock injected as an effect (`std.sys.Clock`)

Core effectful functions declare `needs { std.sys.Clock }` and read `std.sys.Clock.now()`:

- `place_bid(a, bidder, raw_amount, cfg) needs { std.sys.Clock }`
- `place_bid_now(a, bidder: BidderId, amount: Bid, cfg) needs { std.sys.Clock }`
- `tick(a) -> Auction needs { std.sys.Clock }`
- `winner_now(a) -> Option<BidderId> needs { std.sys.Clock }`

They delegate to pure `*_at(..., now_ns)` transitions (`place_bid_at`, `try_bid_at`, `sync_at`, `winner`), so unit tests, `std.Tape` property tests, and the model checker pass explicit timestamps.

Clock providers used in tests and UI:

- **`std.sys.Clock.Test`** (`core_tests.blood`, `@tag("host")`): `std.sys.Clock.Test.advance` and `std.sys.Clock.sleep` drive `place_bid`, `tick`, and `winner_now` and prove they read the injected clock (not wall time).
- **`FrameClock(at_ns)`** (`core.blood`): a pure `std.sys.Clock` layer pinned to a timestamp. `auction.ui.on` wraps `update` in `provide { auction.FrameClock(m.now_ns) } { update(mut m, move msg, move cmds) }` (`m.now_ns` is set to the host frame time on every surface step and in `update` from `Clock.now()`), so all UI-triggered bids and ticks use the **effectful** core API while `surface.wasm` has **zero Wasm imports**.

### 3. TOCTOU-safe bid buttons (amount-carrying messages)

Bid buttons bake the exact dollar amount they display into their `Msg`:

```blood
Msg.BidUser { amount: next_min }
Msg.BidUserPlus2 { amount: next2 }
```

`user_bid(m, amount)` calls `place_bid(acc.auction, who, amount, acc.cfg)` with **that** `amount` — it never recomputes `min_next_raw` at click time and then charges that new number.

Why this matters (race between render and click): suppose the screen shows **`Bid $100`**, and before the click is processed Bot Ada bids `$175` (new minimum `$200`).
- **Old behavior (bug):** click recomputed minimum and silently bid `$200` — $100 more than the user clicked.
- **Fixed behavior:** click delivers `Msg.BidUser { amount: 100 }`; core checks `100` against the current floor `$200` and returns `.Rejected(.BelowIncrement)`. Price stays `$175`, leader stays Bot Ada, `bid_count` is unchanged, and the banner reports a below-minimum rejection.

### 4. Rules summary (`place_bid_at` in `core.blood`)

Validation order for `place_bid_at` (already-refined `Bid` and `BidderId`):
1. **Closed check** (`a.closed || now_ns >= a.ends_at_ns`): latches `closed` via `sync_at` and returns `.Rejected(.AfterClose)` with price, leader, and bid count unchanged.
2. **Already leading** (`high_bidder == bidder`): `.Rejected(.AlreadyLeading)` (you cannot bid against yourself).
3. **Price floor**: `opening` when `bid_count == 0`, else `high_bid + increment` (`checked_add`, overflow rejected as `.Overflow`). Below floor: `.BelowOpening` or `.BelowIncrement`.
4. **Accept**: updates `high_bid`, `high_bidder`, increments `bid_count`, records `last_accept_ns` and `last_accept_deadline_ns`, and applies the exact close top-up (`max(ends_at_ns, now_ns + 30s)` when `remaining_ns <= 30s`, which only increases the deadline when `remaining_ns < 30s`).

`try_bid_at` / `place_bid` for raw `u64` callers check `BidderId` and `Bid` refinements **first** and return `.Rejected(.InvalidAmount)` (no state change) for off-ladder amounts (like `0` or `124`) or bidder `0`.

`winner(a, now_ns)` returns `.Some(id)` **iff** `is_closed(a, now_ns)` and `high_bidder > 0` (validated via `BidderId.check`), else `.None` — derived from the single `high_bidder` slot that never changes once closed.

### 5. Simulated bidders (`sim.blood`) and responsive meter (`ui.blood`)

- **Bots** (slots 0–2 → bidder ids 2–4): `bidder_label` returns `Bot Ada`, `Bot Grace`, `Bot Alan` (used identically in core tests, UI text, and `ui.blood` default banner). `sim_offer` is pure, checks `is_live`, never bids when already leading, never exceeds the bot's private cap in `sim.blood`, only bids `>= min_next_raw` on the `$25` ladder, and gets more aggressive in the final 30s / last 5s.
  - Bot rows render only `Active`, `Leading at $X` (when leading), or `Done` (closed) — no `Max willing` cap text.
  - Bots act from `Msg.Tick` (every ~200ms timer, bot turn cooldown 450ms). There is no `Nudge bots` button in the UI and no fake `nudge` press in `frame.blood`.
- **Responsive meter**: the countdown meter is a `v.grid` with two `ui.GridTrack.Fr` tracks (`Fr { n: clamped }` and `Fr { n: 1.0 - clamped }`) containing `Fill` rects (`meter_fill` and `meter_rest`). Its width is therefore a fraction of the **actual laid-out track width** at any viewport width (narrow phones or wide desktops), with no hardcoded `780px` track constant.

---

## Verification

From the repository root in PowerShell on Windows:

```powershell
# Native blood test (all 14), pure VM blood test (11, skipping 3 @tag("host") tests), blood lint (0 findings)
.\scripts\test.ps1

# Build browser Wasm and run the Node end-to-end test through the real web/window.js
.\scripts\build-web.ps1

# Run the app in real headless Chrome/Edge over HTTP: boot -> click Bid -> close -> Restart
node .\scripts\browser-smoke.mjs

# Regenerate docs/screenshot.png (starts and stops its own ephemeral local server)
node .\scripts\screenshot.mjs
```

Or invoke `blood` directly from `auction/` (after `. .\scripts\dev-env.ps1` on Windows):

```powershell
blood test                                  # 14 passed, 0 failed (native)
blood test --engine vm --skip-tag host       # 11 passed, 0 failed, 0 refused (pure tests on VM)
blood lint                                  # ok: 0 lint findings (from repo root or auction/)
blood build auction --cdylib --target wasm32-unknown-unknown -o ..\web\surface.wasm
```

Three tests carry `@tag("host")` because they use host services unavailable in the VM test lane (`std.sys.Clock.Test` layer host wiring and `ui.web.Surface` C/UI host backends): the clock-effect test in `core_tests.blood` and two `ui.web.Surface` tests in `ui_tests.blood`. Everything else runs on both lanes.

### What is proven and tested

| Suite | File | What it covers |
|---|---|---|
| Unit + clock effect | `core_tests.blood` | `Bid` rejects `< 100` and non-`$25` multiples (`0`, `50`, `99`, `124`), accepts `100`/`125`/`150`; `Increment` rejects non-`$25` steps; `config_new` rejects off-ladder `opening` and zero duration; `BidderId` rejects `0`; off-ladder `try_bid_at` returns `InvalidAmount` without state change. Opening ask (`BelowOpening` vs `InvalidAmount` distinguished), min increment (`BelowIncrement`), `AlreadyLeading`; exact close top-up at `<30s`, boundary `==30s` (`extended == false`, deadline unchanged), and outside window (`>30s`); rejection at exact `now == ends_at` (`closed` was still unlatched) and after close, `closed` latch never resets; unique stable winner; `std.sys.Clock.Test` (`advance`, `sleep`) and `FrameClock` driving effectful `place_bid`/`place_bid_now`/`tick`/`winner_now`. |
| Property tests (`verify.property` + `std.Tape`) | `property_tests.blood` | 4 properties × 1,000 tape-driven trials (seeded, shrunk on failure): (1) `no_bid_after_close` — mixes on-ladder and off-ladder fuzz amounts and exact-deadline jumps, checks `is_closed` against direct `a.closed || next_now >= a.ends_at_ns` and cross-checks `place_bid_at` vs `try_bid_at`; (2) `price_and_extension_law` — accepted bids raise price by `>= increment` and obey exact `max(ends, now + 30s)` top-up including `remaining == 30s` no-op; (3) `single_stable_winner` — no winner while live, unique winner once closed with bids, winner and price never change under late-bid hammering; (4) `sim_offer_respects_rules` — bot policy never violates refinement, cap, minimum increment, already-leading, or live rules and bot accepts inside `<30s` top close up to `now + 30s`. |
| Exhaustive model check (`verify.Model`, `verify.spec`, `explore`, `.assert_proved()`) | `model_tests.blood` | `MAct` alphabet (`Advance` = **+15s** pure clock passage without `sync_at`, `Sync` = `sync_at`, and 6 fixed `(bidder, amount)` on-ladder bid attempts across bidders 1–3). `AuctionModel` implements `init`/`actions`/`step`/`check` and `verify.Named`. Explores **2,974 reachable states and 23,398 transitions** (`max_states` unbounded, `is_exhausted() == true`) via `verify.spec(m).explore(...)` and independently via `.try_explore(...).verdict.assert_proved()`. **Independent oracle:** model `check`/close logic never calls `is_closed` to decide closure — it uses `oracle_closed(a, now) = a.closed || now >= a.ends_at_ns` directly, and cross-checks `winner(...)` output against it. 15s steps divide 30s, so 15s steps land exactly on `remaining == 30s`, `< 30s`, and exact `now == ends_at_ns` **with `closed` latch still false**. Non-vacuity asserts reachable states exist for closed+winner, extended deadline, exact 30s remaining, **unlatched exact-deadline (`!a.closed && now == ends_at_ns`)**, and rejected late-bid attempts leaving price/bidder/count unchanged. Invariants proved: `no_bid_after_close`, `at_most_one_winner`, `price_monotonic`. |
| Mutation gates + live `>` mutation check | `model_tests.blood`, verified against `core.blood` | `verify.assert_all_break([verify.breaks(...)])` verifies the model check catches three planted model bugs and reports each under its exact invariant `op` and `FailureKind.Custom` kind: `AcceptAfterCloseBug` (`no_bid_after_close`), `CloseBoundaryGtBug` (models changing `>=` to `>` in close check: accepts at `now == ends_at` unlatched -> `no_bid_after_close`), and `WinnerFlipBug` (`at_most_one_winner`). Additionally verified live by editing `core.blood` `is_closed` from `>=` to `>`: `blood test` fails 5 tests, including `assert_proved()` on the exhaustive model check (`no_bid_after_close` / `accepted_after_close` counterexample after 7 steps), plus unit and property tests; reverting restores 14/14 green. |
| UI update + surface tests | `ui_tests.blood` | `Msg.Start` arms one timer chain and is idempotent; `Msg.BidUser`/`BidUserPlus2` bid the message-carried amount; off-ladder `amount: 124` gives `InvalidAmount` (`last_event == 5`); **TOCTOU regression** both on `update` and through a real `ui.web.Surface` widget press: render `"Bid $100"`, simulate Bot Ada bidding `$175` without redraw, press the stale `bid1` control -> core rejects `BelowIncrement` (`high_bid` stays `175`, leader `2`, `bid_count` unchanged, not charged `$200`). Also checks: no `"Nudge bots"` control or text, no `"Max willing"` leak, bot names `Bot Ada`/`Bot Grace`/`Bot Alan`, `Restart lot` reopens cleanly, natural close stops timers and removes all `Bid $` buttons, late presses after close do nothing, and **meter width adapts**: at 15s remaining out of 30s (`frac = 0.5`) on 360px (`track ~272pt`) vs 1200px viewports the fill is 50% of each actual track (within 1pt) rather than 50% of a fixed 780px bar. |
| Wasm + real browser E2E | `scripts/wasm-smoke.mjs`, `scripts/browser-smoke.mjs` | `wasm-smoke.mjs` runs `surface.wasm` through unmodified `web/window.js` in Node: zero Wasm imports, initial frame draws quads/text/controls and has non-idle wakeup (`{"kind":"at","deadline":200}` — timer armed on frame 1 without nudge press), finds `"Bid $100"`, clicks it via `EV_A11Y_ACTION` -> `"You bid $100"`, bots bid (`Bot Ada/Grace/Alan`), extension observed (`sawExtension = true`), closes cleanly (observed `t=115.1s` with winner `Bot Alan`, no `Bid $` buttons while closed), stays latched closed across later frames, and `Restart lot` reopens live. `browser-smoke.mjs` runs headless Chrome with WebGPU over HTTP: boots `Blood / Wasm / WebGPU`, verifies controls `["Bid $100", "+2 steps ($150)", "Restart lot"]` and explicitly asserts **no `Nudge bots` button**, clicks the real DOM HTML `Bid` button without error, advances the virtual clock until close removes bid buttons (`["Restart lot"]` remains), restarts via real DOM click, and asserts **zero** console or runtime errors. |

---

## Windows toolchain prerequisites (only needed to rebuild from source)

- **Blood `v0.0.25`** installed at `%USERPROFILE%\.blood` (so `blood` is on `PATH` or `%USERPROFILE%\.blood\bin` is added by `dev-env.ps1`).
- **Node.js** (v20+ recommended, for built-in `WebSocket` used by CDP scripts) for `serve.mjs`, `wasm-smoke.mjs`, `browser-smoke.mjs`, and `screenshot.mjs`.
- **Chrome or Edge** (WebGPU-capable; set `CHROME_PATH` if installed in a non-standard location) for `browser-smoke.mjs` and `screenshot.mjs`.
- **Native builds on Windows** need LLVM/clang and MSVC + Windows SDK libraries/headers:
  - `scripts\dev-env.ps1` locates standard LLVM (`C:\Program Files\LLVM\bin`) and Visual Studio 2022 Community / BuildTools toolsets (supporting `lib\onecore\x64` or `lib\x64`), plus Windows 10/11 SDK `um`/`ucrt`, and sets `BLOOD_CC`, `PATH`, `LIB`, and `INCLUDE`. You can also set `BLOOD_CC`, `LIB`, and `INCLUDE` yourself in a Developer PowerShell instead of using `dev-env.ps1`.
  - If the VS toolset is missing `include\vcruntime.h` and you have no admin rights, `dev-env.ps1` runs `scripts\setup-msvc-headers.ps1` to fetch Microsoft's official CRT header package (SHA-256 verified) into `%USERPROFILE%\.msvc-crt`. Details and why this was needed are recorded in [`OBSTACLES.md`](OBSTACLES.md).
