# Bootstraps MSVC CRT C/C++ headers (`vcruntime.h`, etc.) without administrator rights.
#
# Why this exists on this machine:
# Visual Studio 2022 Community (MSVC 14.44.35207) here has `bin\` and `lib\onecore\x64\` (including
# msvcrt.lib / vcruntime.lib / legacy_stdio_definitions.lib) but NO `include\` directory, and the
# process is not elevated (`IsAdmin = False`). Blood's native tests compile `ui`'s `win/*.c` (D3D12,
# DirectWrite, Win32), which include `<math.h>` -> `<corecrt.h>` -> `<vcruntime.h>`.
#
# This script downloads Microsoft's official signed CRT Headers package for 17.14, verifies its
# pinned SHA-256, and extracts `include/` into `$env:USERPROFILE\.msvc-crt` (user-writable).
param(
    [string]$Dest = "$env:USERPROFILE\.msvc-crt",
    [switch]$Force
)

$ErrorActionPreference = "Stop"

if (-not $Force -and (Test-Path (Join-Path $Dest "vcruntime.h"))) {
    Write-Host "MSVC CRT headers already present at $Dest"
    exit 0
}

$vsixUrl = "https://download.visualstudio.microsoft.com/download/pr/c610cd8c-801b-44b8-a80a-82cc382aeb43/852382a9aa73502b7849c1bcadfb603ba7175c4e8b60e6aba03c7de711d4ece5/Microsoft.VC.14.44.17.14.CRT.Headers.base.vsix"
$expectedSha256 = "852382a9aa73502b7849c1bcadfb603ba7175c4e8b60e6aba03c7de711d4ece5"
$tmpVsix = Join-Path $env:TEMP "Microsoft.VC.CRT.Headers.base.vsix"

Write-Host "Downloading Microsoft CRT headers package..."
& curl.exe -L --fail --retry 3 -sS -o $tmpVsix $vsixUrl
if ($LASTEXITCODE -ne 0) { throw "curl failed with exit code $LASTEXITCODE" }

$hash = (Get-FileHash $tmpVsix -Algorithm SHA256).Hash.ToLowerInvariant()
if ($hash -ne $expectedSha256) {
    throw "SHA-256 mismatch for CRT headers package: got $hash, expected $expectedSha256"
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($tmpVsix)
try {
    $count = 0
    foreach ($entry in $zip.Entries) {
        if ($entry.FullName -match '^Contents/VC/Tools/MSVC/[^/]+/include/(.+)$' -and $entry.Name -ne "") {
            $rel = $Matches[1]
            $out = Join-Path $Dest $rel
            $dir = Split-Path $out -Parent
            if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
            [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $out, $true)
            $count++
        }
    }
    if ($count -eq 0) { throw "No include/ files found inside $tmpVsix" }
    Write-Host "Extracted $count header files to $Dest"
} finally {
    $zip.Dispose()
}
