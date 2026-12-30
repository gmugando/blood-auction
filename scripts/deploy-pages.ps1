# Publishes the static contents of web/ to the root of the `gh-pages` branch for GitHub Pages.
# Does not switch branches or touch your working tree. Run from anywhere:
#   .\scripts\deploy-pages.ps1            # publish current web/
#   .\scripts\deploy-pages.ps1 -Rebuild   # rebuild surface.wasm + smoke test first, then publish
param([switch]$Rebuild)

$ErrorActionPreference = "Stop"

$repoRoot = (git rev-parse --show-toplevel).Trim()
if (-not $repoRoot) { throw "Not inside a git repository" }

if ($Rebuild) {
    & (Join-Path $repoRoot "scripts\build-web.ps1")
    if ($LASTEXITCODE -ne 0) { throw "Wasm rebuild / smoke test failed" }
}

$webDir = Join-Path $repoRoot "web"
if (-not (Test-Path (Join-Path $webDir "index.html"))) { throw "Missing web/index.html" }
if (-not (Test-Path (Join-Path $webDir "surface.wasm"))) { throw "Missing web/surface.wasm" }

$tmpDir = Join-Path $env:TEMP ("gh-pages-index-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tmpDir | Out-Null
$env:GIT_INDEX_FILE = Join-Path $tmpDir "index"

try {
    # Stage web/ files in a temp index (byte-identical, no CRLF conversion), then extract the
    # `web` subtree so its CONTENTS (index.html, surface.wasm, ...) sit at the branch root.
    # Note: git index paths are always relative to repo root, so we unwrap the `web/` prefix.
    Push-Location $webDir
    try {
        git -c core.autocrlf=false add -A .
        if ($LASTEXITCODE -ne 0) { throw "git add failed" }
    } finally {
        Pop-Location
    }
    $outerTree = (git write-tree).Trim()
    $webTree = (git rev-parse "$outerTree`:web").Trim()
    git read-tree $webTree
    if ($LASTEXITCODE -ne 0) { throw "git read-tree failed" }

    # Empty .nojekyll marker at branch root (skips Jekyll processing).
    $emptyFile = Join-Path $tmpDir "empty"
    [System.IO.File]::WriteAllBytes($emptyFile, [byte[]]@())
    $emptyBlob = (git hash-object -w $emptyFile).Trim()
    git update-index --add --cacheinfo "100644,$emptyBlob,.nojekyll"
    if ($LASTEXITCODE -ne 0) { throw "git update-index .nojekyll failed" }

    $tree = (git write-tree).Trim()
    if (-not $tree) { throw "git write-tree failed" }
    $rootEntries = @(git ls-tree --name-only $tree)
    foreach ($required in @("index.html", "surface.wasm", "host.js", "ui.wgsl")) {
        if ($rootEntries -notcontains $required) { throw "Refusing to publish: '$required' missing from branch root (got: $($rootEntries -join ', '))" }
    }

    $parent = git rev-parse --verify --quiet "refs/remotes/origin/gh-pages"
    if ($LASTEXITCODE -eq 0 -and $parent) {
        $commit = (git commit-tree $tree -p $parent.Trim() -m "Publish web/ to GitHub Pages").Trim()
    } else {
        $commit = (git commit-tree $tree -m "Publish web/ to GitHub Pages").Trim()
    }

    git push origin "${commit}:refs/heads/gh-pages"
    if ($LASTEXITCODE -ne 0) { throw "git push to gh-pages failed" }
    Write-Output "Published web/ to gh-pages ($commit)."
    Write-Output "Live URL: https://gmugando.github.io/blood-auction/ (GitHub Pages usually updates within ~30s)"
} finally {
    Remove-Item Env:\GIT_INDEX_FILE -ErrorAction SilentlyContinue
    Remove-Item $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
