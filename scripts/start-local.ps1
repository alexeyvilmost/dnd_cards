param(
  [ValidateSet('start','status','stop')][string]$Action = 'start',
  [string]$DatabaseName,
  [string]$EnvironmentFile,
  [string]$GoExecutable,
  [string]$PgBin
)
$ErrorActionPreference = 'Stop'
$options = @()
if ($DatabaseName) { $options += '--database', $DatabaseName }
if ($EnvironmentFile) { $options += '--env-file', $EnvironmentFile }
if ($GoExecutable) { $options += '--go', $GoExecutable }
if ($PgBin) { $options += '--pg-bin', $PgBin }
node (Join-Path $PSScriptRoot 'start-local.mjs') $Action @options
exit $LASTEXITCODE
