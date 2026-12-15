param(
  [ValidateSet('api','frontend','campaigns')][string]$Service = 'frontend',
  [string]$EnvironmentFile = (Join-Path $env:LOCALAPPDATA 'dnd-cards-dev/local-env.json'),
  [ValidatePattern('^[a-z][a-z0-9_]*$')][string]$DatabaseName = 'campaigns_acceptance_20261015'
)
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path $PSScriptRoot -Parent
$siteOrigin = 'http://localhost:3015'
if ($Service -eq 'api') {
  $taskConfig = Get-Content -LiteralPath $EnvironmentFile -Raw | ConvertFrom-Json
  $taskDatabase = [UriBuilder]$taskConfig.DATABASE_URL
  if (!$taskDatabase.Uri.IsLoopback) { throw 'This launcher requires a local database' }
  $taskDatabase.Path = $DatabaseName
  $env:DATABASE_URL = $taskDatabase.Uri.AbsoluteUri
  $env:JWT_SECRET = 'campaigns-local-acceptance-only-20261015-not-for-production'
  $env:PORT = '8082'
  $env:GIN_MODE = 'release'
  $env:CORS_ALLOWED_ORIGINS = $siteOrigin
  $env:OAUTH_FRONTEND_ORIGIN = $siteOrigin
  $env:SOURCE_COMMIT = 'local-campaigns-acceptance'
  $env:RULES_WORKER_URL = 'http://127.0.0.1:8099'
  Set-Location (Join-Path $taskRoot 'backend')
  & (Join-Path $taskRoot 'outputs/campaigns-acceptance-api.exe')
} elseif ($Service -eq 'campaigns') {
  Set-Location $taskRoot
  docker compose -f docker-compose.campaigns.yml up --build -d
} else {
  Set-Location (Join-Path $taskRoot 'frontend')
  $env:VITE_API_URL = '/'
  $env:DEV_CANONICAL_ORIGIN = $siteOrigin
  $env:DEV_API_PROXY_TARGET = 'http://127.0.0.1:8082'
  $env:DEV_CAMPAIGNS_PROXY_TARGET = 'http://127.0.0.1:8091'
  node node_modules/vite/bin/vite.js --config vite.config.ts --host 127.0.0.1 --port 3015 --strictPort
}
exit $LASTEXITCODE
