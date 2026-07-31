$ErrorActionPreference = "Stop"
$projectRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $projectRoot

if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
  throw "Bun was not found. Install Bun 1.3.14 or newer on Windows."
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "Node.js was not found. Install Node.js 24 on Windows."
}

bun install --frozen-lockfile
bun run typecheck
bun test
bun run make:win

Write-Host "Windows installer created in out/make/squirrel.windows/x64/"
