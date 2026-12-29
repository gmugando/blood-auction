# Rebuilds web/surface.wasm from auction/ and verifies it against web/window.js in Node.
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "dev-env.ps1")

$root = Split-Path $PSScriptRoot -Parent
$pkgDir = Join-Path $root "auction"
$outWasm = Join-Path $root "web\surface.wasm"

Push-Location $pkgDir
try {
    blood build auction --cdylib --target wasm32-unknown-unknown -o $outWasm
    if ($LASTEXITCODE -ne 0) { throw "wasm build failed ($LASTEXITCODE)" }
} finally {
    Pop-Location
}

node (Join-Path $PSScriptRoot "wasm-smoke.mjs")
if ($LASTEXITCODE -ne 0) { throw "wasm smoke test failed ($LASTEXITCODE)" }
