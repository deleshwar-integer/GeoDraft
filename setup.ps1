param(
    # Also install the optional SAM 2 road-detail dependencies (large download).
    [switch]$Sam2,
    # One line per step instead of the full tool output (used by run.ps1).
    [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
$engineDirectory = Join-Path $PSScriptRoot 'automation_tool'
$workbenchDirectory = Join-Path $PSScriptRoot 'geodraft-workbench'
$envPath = Join-Path $engineDirectory '.env'
$check = [char]0x2714
$cross = [char]0x2718

# Runs a native command. Quiet mode prints one status line and shows the output only on failure.
function Invoke-Step([string]$Label, [string]$Directory, [scriptblock]$Action) {
    Push-Location -LiteralPath $Directory
    try {
        if (-not $Quiet) {
            & $Action
            if ($LASTEXITCODE -ne 0) { throw "$Label failed." }
            return
        }
        $timer = [Diagnostics.Stopwatch]::StartNew()
        $ErrorActionPreference = 'Continue'
        $output = & $Action 2>&1 | Out-String
        $code = $LASTEXITCODE
        $elapsed = '{0:N1}s' -f $timer.Elapsed.TotalSeconds
        if ($code -ne 0) {
            Write-Host "  $cross  $Label" -ForegroundColor Red
            Write-Host $output
            throw "$Label failed."
        }
        Write-Host -NoNewline "  $check  " -ForegroundColor Green
        Write-Host -NoNewline $Label.PadRight(28)
        Write-Host $elapsed -ForegroundColor DarkGray
    } finally {
        Pop-Location
    }
}

Get-Command node, npm.cmd -ErrorAction Stop | Out-Null
$nodeMajor = & node -p "process.versions.node.split('.')[0]"
if ($LASTEXITCODE -ne 0 -or [int]$nodeMajor -lt 24) {
    throw 'Install Node.js 24 or newer before running setup.'
}

if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
    Invoke-Step 'Install uv' $PSScriptRoot {
        & powershell -NoProfile -ExecutionPolicy Bypass -Command 'irm https://astral.sh/uv/install.ps1 | iex'
    }
    $env:Path = "$env:USERPROFILE\.local\bin;$env:Path"
}

if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
    Invoke-Step 'Install pnpm' $PSScriptRoot { & npm.cmd install --global pnpm }
    $env:Path = "$env:APPDATA\npm;$env:Path"
}

# uv creates automation_tool/.venv (installing Python 3.12 if needed) and installs uv.lock exactly.
$syncArgs = @('sync', '--locked')
if ($Sam2) { $syncArgs += @('--group', 'sam2') }
Invoke-Step 'Python packages (uv)' $engineDirectory { & uv @syncArgs }
Invoke-Step 'Node packages (pnpm)' $workbenchDirectory { & pnpm install --frozen-lockfile }

if (-not (Test-Path -LiteralPath $envPath)) {
    Copy-Item -LiteralPath (Join-Path $engineDirectory '.env.example') -Destination $envPath
    Write-Host "  $check  Created automation_tool\.env from the example" -ForegroundColor Green
}

if (-not $Quiet) {
    Write-Host 'Setup complete. From geodraft-workbench, run pnpm dev.'
}
