# Dot-source this file to configure PATH / BLOOD_CC / LIB / INCLUDE for Blood native builds and tests
# on Windows (searches standard LLVM, Visual Studio 2022 / BuildTools, and Windows SDK install roots):
#   . "$PSScriptRoot\dev-env.ps1"   (from scripts/*.ps1)
#   . .\scripts\dev-env.ps1         (from repo root)

$ErrorActionPreference = "Stop"

$llvmBin = "C:\Program Files\LLVM\bin"
$bloodBin = "$env:USERPROFILE\.blood\bin"
foreach ($p in @($llvmBin, $bloodBin)) {
    if (Test-Path $p) {
        $parts = $env:PATH -split ';'
        if ($parts -notcontains $p) { $env:PATH = "$p;$env:PATH" }
    }
}
$clang = Join-Path $llvmBin "clang.exe"
if (Test-Path $clang) { $env:BLOOD_CC = $clang }

# Locate MSVC toolset with lib\onecore\x64\msvcrt.lib (or lib\x64\msvcrt.lib as fallback).
$msvcRoots = @(
    "C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Tools\MSVC",
    "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\MSVC",
    "C:\Program Files\Microsoft Visual Studio\2022\BuildTools\VC\Tools\MSVC"
)
$msvcLibDir = $null
$msvcIncludeDir = $null
foreach ($root in $msvcRoots) {
    if (-not (Test-Path $root)) { continue }
    $cands = Get-ChildItem $root -Directory | Sort-Object Name -Descending
    foreach ($c in $cands) {
        $onecore = Join-Path $c.FullName "lib\onecore\x64"
        $desk = Join-Path $c.FullName "lib\x64"
        if (-not $msvcLibDir) {
            if (Test-Path (Join-Path $onecore "msvcrt.lib")) { $msvcLibDir = $onecore }
            elseif (Test-Path (Join-Path $desk "msvcrt.lib")) { $msvcLibDir = $desk }
        }
        if (-not $msvcIncludeDir -and (Test-Path (Join-Path $c.FullName "include\vcruntime.h"))) {
            $msvcIncludeDir = Join-Path $c.FullName "include"
        }
    }
}
if (-not $msvcLibDir) { throw "Could not find MSVC msvcrt.lib (lib\onecore\x64 or lib\x64)" }

# Ensure CRT headers (vcruntime.h etc.) exist even when VS toolset include/ is missing and no admin rights.
$localCrtHeaders = "$env:USERPROFILE\.msvc-crt"
if (-not $msvcIncludeDir) {
    if (-not (Test-Path (Join-Path $localCrtHeaders "vcruntime.h"))) {
        & (Join-Path $PSScriptRoot "setup-msvc-headers.ps1") -Dest $localCrtHeaders
    }
    $msvcIncludeDir = $localCrtHeaders
}

# Locate Windows 10/11 SDK (ucrt + um).
$sdkRoot = "C:\Program Files (x86)\Windows Kits\10"
$sdkLibVersion = Get-ChildItem (Join-Path $sdkRoot "Lib") -Directory |
    Where-Object { (Test-Path (Join-Path $_.FullName "ucrt\x64\ucrt.lib")) -and (Test-Path (Join-Path $_.FullName "um\x64\kernel32.lib")) } |
    Sort-Object Name -Descending | Select-Object -First 1
$sdkIncVersion = Get-ChildItem (Join-Path $sdkRoot "Include") -Directory |
    Where-Object { Test-Path (Join-Path $_.FullName "ucrt\corecrt.h") } |
    Sort-Object Name -Descending | Select-Object -First 1
if (-not $sdkLibVersion -or -not $sdkIncVersion) { throw "Windows 10/11 SDK libs/includes not found under $sdkRoot" }

$sdkLib = $sdkLibVersion.FullName
$sdkInc = $sdkIncVersion.FullName
$env:LIB = "$msvcLibDir;$sdkLib\um\x64;$sdkLib\ucrt\x64"
$env:INCLUDE = "$msvcIncludeDir;$sdkInc\ucrt;$sdkInc\um;$sdkInc\shared;$sdkInc\winrt"
