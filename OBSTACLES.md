# Obstacles in Blood (language, docs, tooling, libraries)

Notes collected while building and hardening this project on Windows with Blood `v0.0.25` (`ui`, `ui.web`, `verify` pinned in `package.lock`). Grouped by area, roughly in the order encountered. Paths like `pkg/ui/...` refer to files in the `anomalyco/blood` repository or the package cache (`%LOCALAPPDATA%\blood\cache\v1\pkgs\<hash>\...` on Windows).

## A. Installer and toolchain setup on Windows

1. **`install.ps1` download stalled at 0 bytes.**
   Running the official installer script hung with a 0-byte partial download. Downloading the release archive directly with `curl.exe -L` worked immediately.

2. **Installer archive filename must match `SHA256SUMS.txt` basename.**
   Checksum lookup matches by basename, so renaming the downloaded zip/tarball breaks verification unless named exactly as listed in `SHA256SUMS.txt`.

3. **Clang / `lld-link` detection and native `LIB`/`INCLUDE` probing fail on some VS layouts.**
   LLVM installed in a non-`PATH` directory (e.g. `Program Files\LLVM\bin`) was missed; `blood` needed `BLOOD_CC` set explicitly to `clang.exe`. Blood's native auto-probe also failed to find usable MSVC `LIB` when the toolset only had `lib\onecore\x64` (not `lib\x64`), so explicit `LIB` and `INCLUDE` environment variables were required for native `blood test` / `blood build`. `scripts/dev-env.ps1` handles these probes automatically.

4. **Missing MSVC `include\` directory + non-admin shell blocks even pure domain tests.**
   A VS Community toolset had `bin\` and `lib\` but no `include\` (`vcruntime.h` missing), and a non-elevated shell could not install Visual Studio components. Because `pkg/ui` contains C sources, even running domain-only unit tests compiles C and fails with `fatal error: 'vcruntime.h' file not found`. `scripts/setup-msvc-headers.ps1` works around this without admin rights by fetching Microsoft's official CRT headers vsix (SHA-256 pinned) into `%USERPROFILE%\.msvc-crt`.

5. **Three source trees to consult for one version of truth.**
   `std` lives in the install/repo, docs and skill live in the Blood repo/skill, while resolved deps `ui`, `ui.web`, and `verify` live in `%LOCALAPPDATA%\blood\cache\v1\pkgs\<blake3>\...`. A local checkout of `blood` can be at a slightly different commit than `package.lock` (for instance `ui` blake3 `76cd50b4…` vs `ui.web` `5184ec56…` from the same lock). Also methods use receiver-qualified names (`pub fn Surface.step_with`, `fn Scene.step_with`), so grepping for `fn step_with` misses them; grep `fn .*step_with` or `Surface\.step_with`.

## B. `ui`, `ui.web`, and browser/Wasm host integration

6. **`Dep` for `ui` requires non-obvious `allow_ffi` and `allow_callbacks` flags.**
   `Dep { name: "ui", source: .Blood }` is rejected until you write:
   `Dep { name: "ui", source: .Blood, allow_ffi: true, allow_callbacks: ["blood_ui_live_relayout_cb"] }`.
   You discover the exact callback symbol only from compiler error text or `ui` sources. Wasm exports likewise need `ffi: Ffi { symbols: [...] }` in `package.blood`.

7. **`window.js` rejects ALL Wasm imports, and `Clock.Live` cannot link on Wasm — conflicting with Clock-effect intuition.**
   - `std.sys.Clock` guidance points toward `std.sys.Clock.Live` or a host-backed service. In `ui.web`, `window.js` instantiates Wasm with `{}` imports and throws on *any* import.
   - `std.sys.Clock.Live` fails to link for `wasm32-unknown-unknown` (references WASI `__wasi_clock_time_get`).
   - Result: the "inject `Clock.Live` on live targets" pattern cannot run inside `ui.web`'s zero-import sandbox. We bridge the frame's `now_ns` through a custom pure layer `FrameClock(at_ns): std.sys.Clock` opened with `provide` inside `on`, so effectful core functions run against the frame clock while `surface.wasm` keeps **zero Wasm imports**.

8. **`ui.web.Surface` has no public `send`/`post` method for lifecycle messages (and `Surface.win` is a bare field).**
   - `Surface` exposes `step` / `step_with` / `edit_with` / `copy_controls`, etc., but no method on `Surface` itself to enqueue a `Msg` or schedule `cmds.after` from host startup code.
   - On page load no `on` callback has run yet, so no `cmds.after` timer is scheduled and an auction driven purely by timers would sit static until the first click. The original version worked around this with a synthetic `EV_A11Y_ACTION` press on a visible `"Nudge bots"` button.
   - **Resolution:** `ui.dispatch_with(mut surf.win, mut model, msg, draw, on)` (`pkg/ui` `step.blood`) is public and can deliver a real lifecycle message (`Msg.Start`) directly to `on` and run `draw`. `Surface.win` is a bare field (no `pub`/`priv` keyword) which the compiler currently treats as public across packages — itself a discoverability trap because readers assume bare fields are internal. Related trap: `EV_A11Y_ACTION` on the very first uncommitted frame cannot find widgets; you must commit one plain frame first.

9. **`step_with` / `draw` caching trap: changing `Model` fields and stepping with `kind=0` leaves stale layout and controls.**
   - `Scene.step_with` only calls `draw` when redraw flags are set (an event/message ran, viewport changed, or animation demands it). Mutating `m.now_ns` directly and calling `surf.step_with(mut m, 0, 0, 0, 0, 0, draw, on)` does **not** re-run `draw`.
   - Consequence in tests: `copy_controls` and `win.rect_of(id)` (which reads `shown.presented`) keep reporting pre-change buttons and rects even though `m.now_ns` moved. Tests that jump view time without timers must either draw on a fresh surface or trigger a real event/message before asserting rendered rects or controls.

10. **Host event `kind` for timer wakeups is `0`, while `EV_TICK` is `1`; animations need `.Instant` in tests.**
    - In `web/host.js` timer callbacks call `send()` with default `type = 0`, whereas `ui.engine.EV_TICK` is `1u32`. Stepping with `kind=1` vs `kind=0` takes different paths in `route_event_tick_with` / `dispatch_host_event`.
    - `ui` motion also keeps scheduling frames after state changes unless tests call `surf.win.prefer(.Instant)`.

11. **Shaders file naming: `ui.wgsl` does not exist by that name in the repo.**
    `render.js` fetches `new URL('ui.wgsl', import.meta.url)`, but `pkg/ui` stores shaders in platform includes such as `pkg/ui/linux/shaders.wgsl.inc` (copied and renamed to `ui.wgsl` by preview build scripts).

12. **`GridTrack.Fr` + `Sizing` options vs naive fixed-width bars.**
    `ui.Box` sizing is `Fixed { pt }` / `Fill` / `Hug` (no percentage `Sizing`), so a responsive progress/meter fill cannot be expressed as `w: .Pct(...)`. Using `v.grid` with two `ui.GridTrack.Fr` tracks (`Fr { n: frac }`, `Fr { n: 1.0 - frac }`) and `Fill` rects inside works cleanly, but note `layout.blood`'s `grow_w` uses natural cell widths as floors for `Fr` tracks when the grid is `unnarrowed` — a non-empty child with large intrinsic width (`Hug` text etc.) would distort the track ratio. Empty `Fill` rects (`nat.w == 0`) avoid that entirely.

## C. Effects, `provide`, and testing lanes

13. **`draw`/`on` callback types have no `needs`, and host-service layers cannot be provided in arbitrary functions.**
    - `ui.web.Surface.step_with` expects `draw` and `on` with no `needs` clause, so an effectful `update` declaring `needs { std.sys.Clock }` cannot be passed directly. Opening `provide { FrameClock(m.now_ns) } { update(...) }` inside `on` works because `FrameClock` is a **pure user-defined layer** needing no host service.
    - By contrast, host-service layers such as `std.sys.SystemStdio` are rejected in non-entry functions (`service_wiring: cannot provide layer ... without holding its service`), so you cannot open one in a helper or `draw` just to print debug output. The docs never show how to bridge `needs { std.sys.Clock }` domain code from `ui.App.on` with a frame-pinned layer.

14. **`blood test --engine vm` refuses host-effect tests with exit code 2.**
    Tests touching `ui.web.Surface` or `std.sys.Clock.Test` host wiring fail under `--engine vm` with `host effects require native execution`, incrementing `refused`, which fails the run. Tag them `@tag("host")` and run `blood test --engine vm --skip-tag host`. The docs table mainly emphasizes that Tape/fibers need `vm`, suggesting `vm` is a strict superset when it is actually a different runtime with refusals. Also, `@tag("host")` is only legal on `test` blocks — putting it on a helper `fn` fails with an unhelpful `construct: malformed` load error.

15. **`let mut` is removed, and `mut` precedes parameter names (pass-by-reference).**
    - `let mut x = ...` is rejected (`let` bindings are mutable by default).
    - `t: mut std.Tape` is rejected; write `mut t: std.Tape` in the parameter list and repeat `mut t` at every call site (`f(mut t)`). Without `mut` on both declaration and call site, a param is a read borrow, so mutations inside the helper are lost or rejected.

## D. Refinement types, privacy, and domain encapsulation

16. **Refinement types do not behave like plain `u64` in generic/trait contexts.**
    - `type Bid = u64 where self >= 100 && self % 25 == 0` supports `Bid(raw)` (traps on violation), `Bid.check(raw)` (`Option<Bid>`), and implicit unwrap to `u64` in a typed binding `let x: u64 = b`.
    - It does **not** give `.to_u64()` (write `let x: u64 = b` first) or `std.Show` (`"${b}"` interpolation fails — unwrap to `u64` first).
    - `Option<BidderId>` (an `Option` over a refinement type) does not get `std.Eq`, so `winner(...) == Option.None` fails to compile; you must use `is Option.None` or `match` and unwrap to `u64`. Meanwhile `@derive(Copy, std.Eq, std.Hash)` on a *struct* whose fields include a refinement (`Config` holding `increment: Increment`) works, and `Option<T>` pattern matching (`is .Some(...)` / `.None`) works throughout.

17. **`priv` field rules have a sharp namespace boundary that is easy to over- or under-estimate.**
    - `priv` struct fields can be **read** by plain field syntax (`a.high_bid`) anywhere in the **same package**, even from a different namespace such as `namespace auction.ui`. Only construction literals (`Auction { ... }`), struct update (`Auction { ..a }`), struct patterns, field writes, and `mut` field borrows are restricted to the declaring namespace (`auction`) or companion methods `fn Auction.f`.
    - Companion methods must be `fn Auction.f` on `Auction` itself (or free fns directly in `namespace auction`): putting a helper in `namespace auction.ui` does not grant construction rights.
    - `priv` top-level `fn`/`type` names resolve bare only inside the same namespace + package; from a sub-namespace (`auction.ui`) refer to `pub` items bare or qualify sibling `priv` items with `auction.`.
    - Bare fields (no `pub` or `priv`) are public for now — mixing bare and `priv` fields in `pkg` types is surprising when auditing encapsulation.

18. **`blood lint` `unwired_export` rejects public constructors/getters used only by tests or external callers.**
    Public API intended for library consumers (like `config_new` or config getters) triggers `warning lint[unwired_export]` (and fails lint exit status) if no non-test code in the package reaches it. Wiring `default_config`, `init_model`, and core helpers through those public functions satisfies the linter and avoids parallel construction paths, but it is an unexpected coupling between lint and API design.

## E. Strings, I/O, `verify`, and CLI rough edges

19. **`$$` consumes BOTH dollar characters — literal `$` before `${x}` needs three dollar signs.**
    To render `"$125"` we naturally wrote `"$${next_min}"`. In Blood interpolation `$$` is an escape producing one literal `$` (and swallowing the second `$` before `{next_min}`), producing literal `${next_min}`. You must write `"$$${next_min}"`. Compiles cleanly; only fails visually at runtime.

20. **No `std.io.println`; `dbg(...)` exists but is silent on cached/passing runs unless `--show-output` or failure.**
    `println` does not exist. `dbg("state=${x}")` is a convenient builtin for interpolation, and `std.sys.Stdio.write_out` works inside `provide { std.sys.SystemStdio }` in `test`, but `blood test` swallows stdout for passing and cached test results (`executed=5 ... cached=9`) unless `--show-output` is passed or an assertion fails. `assert` failure messages print only the compared operands, not surrounding locals unless you build them into the expression.

21. **`std.u64.checked_add` raises `std.Overflow` failure rather than returning `Option<u64>`.**
    Naming suggests Rust's `checked_add() -> Option<u64>`, but in Blood it raises the failure `std.Overflow` (handled with `try { ... } catch { std.Overflow => ... }`), whereas `saturating_add` is total.

22. **`verify` ergonomics and docs gaps.**
    - `verify.property` shrinking is genuinely good (prints draws, seed, replay token, `--replay`), but shrink budgets sometimes stop with `shrink budget ran out: not proven minimal` on multi-field tape walks.
    - `verify.breaks(name, proof, op:, kind:)` matches exact `FailureKind` values: when multiple mutations coexist with a broken `core`, a mutation can trip a different invariant first (e.g. `WinnerFlipBug` tripping `no_bid_after_close` while `is_closed` itself is broken). Mutation gates only mean something when `core` is otherwise sound.
    - `FailureKind.Custom("...")` must be repeated verbatim in both `check` and `verify.breaks`; typos compile and only fail at `assert_all_break` time.
    - Details of `verify.Model` (`actions`, `step`, `check`, `Named.action_name`), `verify.spec(...).explore` vs `.try_explore(...).verdict.assert_proved()`, `Space.states_len()` / `generated_edges()` / `is_exhausted()` / `get_cloned()` are sparsely documented in `docs/guide/testing.md` and mostly learned from `pkg/verify` sources in the cache.

23. **CLI / package papercuts.**
    - `blood map --sig` rejects comma-separated patterns.
    - `blood test` with an empty workspace `members` list or a `-k` filter matching zero tests exits non-zero (`refused=1` / `listed=0 picked=0`), making early bring-up look broken.
    - `large_copy_struct` lint (>64-byte `Copy` structs such as `Model` or `Auction` wrappers) requires `blood-lint.json` (`{"allow": ["large_copy_struct"]}`) in **both** workspace root and package root because `blood lint` reads config relative to its working directory.
