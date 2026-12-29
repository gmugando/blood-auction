# Runs the full native test suite, the pure VM-lane tests, and blood lint.
param([switch]$SkipVm)

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "dev-env.ps1")

$root = Split-Path $PSScriptRoot -Parent
$pkgDir = Join-Path $root "auction"

Push-Location $pkgDir
try {
    Write-Host "== blood test (native, all tests including host-effect Clock and ui.web Surface tests) =="
    blood test
    if ($LASTEXITCODE -ne 0) { throw "native blood test failed ($LASTEXITCODE)" }

    if (-not $SkipVm) {
        Write-Host "== blood test --engine vm --skip-tag host (pure tests on deterministic VM) =="
        blood test --engine vm --skip-tag host
        if ($LASTEXITCODE -ne 0) { throw "vm blood test failed ($LASTEXITCODE)" }
    }

    Write-Host "== blood lint =="
    Push-Location $root
    try {
        blood lint
        if ($LASTEXITCODE -ne 0) { throw "blood lint failed ($LASTEXITCODE)" }
    } finally {
        Pop-Location
    }
} finally {
    Pop-Location
}
