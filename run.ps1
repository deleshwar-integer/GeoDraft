# One command: install/update dependencies, then start web, API and engine.
# Usage: .\run.ps1          (add -Sam2 to include the optional SAM 2 packages)
param([switch]$Sam2)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$env:Path = "$env:USERPROFILE\.local\bin;$env:APPDATA\npm;$env:Path"

Write-Host ''
Write-Host -NoNewline '  GeoDraft' -ForegroundColor Cyan
Write-Host '  dev environment' -ForegroundColor DarkGray
Write-Host ''

# Fast when nothing changed (well under a second); installs what's missing otherwise.
& (Join-Path $PSScriptRoot 'setup.ps1') -Sam2:$Sam2 -Quiet

$busy = 5173, 4173, 8000 | Where-Object {
    Get-NetTCPConnection -LocalPort $_ -State Listen -ErrorAction SilentlyContinue
}
if ($busy) {
    Write-Host ''
    Write-Host "  Port(s) $($busy -join ', ') already in use. Is the app already running? Stop it first (Ctrl+C in its terminal)." -ForegroundColor Red
    exit 1
}

Write-Host "  $([char]0x2192)  Starting web, API and engine..." -ForegroundColor DarkGray
Write-Host ''
Push-Location -LiteralPath (Join-Path $PSScriptRoot 'geodraft-workbench')
try {
    & pnpm --silent dev
} finally {
    Pop-Location
}
