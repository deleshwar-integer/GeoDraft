$ErrorActionPreference = 'Stop'
$engineDirectory = Join-Path $PSScriptRoot 'automation_tool'
$workbenchDirectory = Join-Path $PSScriptRoot 'geodraft-workbench'
$pythonPath = Join-Path $engineDirectory '.venv/Scripts/python.exe'
$envPath = Join-Path $engineDirectory '.env'

Get-Command python, node, npm.cmd -ErrorAction Stop | Out-Null
$nodeMajor = & node -p 'process.versions.node.split(".")[0]'
if ($LASTEXITCODE -ne 0 -or [int]$nodeMajor -lt 24) {
    throw 'Install Node.js 24 or newer before running setup.'
}

if (-not (Test-Path -LiteralPath $pythonPath -PathType Leaf)) {
    & python -m venv (Join-Path $engineDirectory '.venv')
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the Python virtual environment.' }
}

& $pythonPath -m pip install -r (Join-Path $engineDirectory 'requirements.txt')
if ($LASTEXITCODE -ne 0) { throw 'Python dependency installation failed.' }

Push-Location -LiteralPath $workbenchDirectory
try {
    & npm.cmd ci
    if ($LASTEXITCODE -ne 0) { throw 'Workbench dependency installation failed.' }
} finally {
    Pop-Location
}

if (-not (Test-Path -LiteralPath $envPath)) {
    Copy-Item -LiteralPath (Join-Path $engineDirectory '.env.example') -Destination $envPath
}

Write-Host 'Setup complete. From geodraft-workbench, run npm.cmd run dev.'