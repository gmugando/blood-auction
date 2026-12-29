# Third-Party Notices

This project builds on **Blood** (`https://github.com/anomalyco/blood`), which is licensed under the MIT License, **Copyright (c) 2026 Anomaly**.

## Vendored files in `web/`

The following files in `web/` are copied verbatim (unmodified, byte-for-byte SHA-256 matches) from Blood tag `v0.0.25` (commit `427981f4d5a53da52eaa1f70b75170bd23c2de46`) and are Copyright (c) 2026 Anomaly, licensed under the MIT License below:

| Vendored file | Upstream path in `anomalyco/blood` | Package |
|---|---|---|
| `web/abi.js` | `pkg/ui/web/js/abi.js` | `ui.web` |
| `web/trap.js` | `pkg/ui/web/js/trap.js` | `ui.web` |
| `web/host.js` | `pkg/ui/web/js/host.js` | `ui.web` |
| `web/window.js` | `pkg/ui/web/js/window.js` | `ui.web` |
| `web/render.js` | `pkg/ui/web/js/render.js` | `ui.web` |
| `web/editor.js` | `pkg/ui/web/js/editor.js` | `ui.web` |
| `web/ui.wgsl` | `pkg/ui/linux/shaders.wgsl.inc` (renamed to `ui.wgsl` as `render.js` fetches `ui.wgsl`, matching Blood's preview packaging) | `ui` |

`web/index.html` is project-authored markup written for Blood's `ui.web` browser host (`host.js`) DOM mount-point conventions.

## Code compiled into `web/surface.wasm` and pulled as package dependencies

`web/surface.wasm` is compiled from this repository's `auction/` sources and incorporates compiled code from Blood's standard library and the `ui`, `ui.web` (and their transitive `abi`, `color`, `gpu`, `motion`, `ui.authority`, `ui.doc`, `ui.handoff`, `ui.render_plan`, `ui.tokens`) packages from `anomalyco/blood`. Tests additionally use `pkg/verify` from `anomalyco/blood`. All of these are Copyright (c) 2026 Anomaly, licensed under the MIT License below (exact pinned commits are recorded in `package.lock`).

## Blood MIT License

```
MIT License

Copyright (c) 2026 Anomaly

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
