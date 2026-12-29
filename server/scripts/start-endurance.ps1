# Start the three-hour suite independently of this terminal. Run from PowerShell.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$logs = Join-Path $root 'dist/endurance'
New-Item -ItemType Directory -Force -Path $logs | Out-Null
docker info --format '{{.ServerVersion}}' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Start Docker Desktop before running the test.' }
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$stdout = Join-Path $logs "$stamp.log"
$stderr = Join-Path $logs "$stamp-error.log"
$worker = Start-Process -FilePath (Get-Command node.exe).Source -WorkingDirectory $root -WindowStyle Hidden -PassThru -ArgumentList 'server/scripts/test-postgres.js','--realtime' -RedirectStandardOutput $stdout -RedirectStandardError $stderr
[PSCustomObject]@{ LauncherPid=$worker.Id; Progress=$stdout; Errors=$stderr }
