param(
  [ValidateSet('api','frontend','worker')][string]$Service='frontend',
  [ValidateRange(1,65535)][int]$FrontendPort=3001,
  [string]$EnvironmentFile="$env:LOCALAPPDATA/dnd-cards-dev/local-env.json",
  [ValidatePattern('^[a-z][a-z0-9_]*$')][string]$DatabaseName='handouts_local_20261023'
)
$ErrorActionPreference='Stop'
$taskRoot=Split-Path $PSScriptRoot -Parent
$siteOrigin='http://localhost:3001'
if($Service -eq 'frontend'){
  $env:VITE_API_URL='/'
  $env:DEV_API_PROXY_TARGET='http://127.0.0.1:8080'
  $env:DEV_CANONICAL_ORIGIN=$siteOrigin
  Set-Location (Join-Path $taskRoot 'frontend')
  node node_modules/vite/bin/vite.js --config vite.config.ts --host 127.0.0.1 --port $FrontendPort --strictPort
}elseif($Service -eq 'worker'){
  $taskConfig=Get-Content -LiteralPath $EnvironmentFile -Raw | ConvertFrom-Json
  $env:RULES_WORKER_TOKEN=$taskConfig.RULES_WORKER_TOKEN
  Set-Location (Join-Path $taskRoot 'frontend')
  $env:PORT='8090'
  $env:RULES_ARTIFACTS_DIR=Join-Path $taskRoot 'outputs/handouts-rules-artifacts'
  node worker/build.mjs
  if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}
  node worker/dist/server.mjs
}else{
  $taskConfig=Get-Content -LiteralPath $EnvironmentFile -Raw | ConvertFrom-Json
  foreach($taskSetting in $taskConfig.PSObject.Properties){[Environment]::SetEnvironmentVariable($taskSetting.Name,[string]$taskSetting.Value,'Process')}
  $taskDatabase=[UriBuilder]$env:DATABASE_URL
  if(-not $taskDatabase.Uri.IsLoopback){throw 'Local database required'}
  $taskDatabase.Path=$DatabaseName
  $env:DATABASE_URL=$taskDatabase.Uri.AbsoluteUri
  $env:PORT='8080'
  $env:RULES_WORKER_URL='http://127.0.0.1:8090'
  $env:CORS_ALLOWED_ORIGINS=$siteOrigin
  # Reuse the existing local OAuth application settings, while keeping callbacks
  # on loopback. Production callback values from .env must not be used here.
  foreach($taskLine in Get-Content -LiteralPath (Join-Path $taskRoot '.env')){
    if($taskLine -match '^\s*(OAUTH_(?:GOOGLE|YANDEX)_(?:CLIENT_ID|CLIENT_SECRET))\s*=\s*(.*?)\s*$'){
      $taskKey=$matches[1]
      if(-not [Environment]::GetEnvironmentVariable($taskKey,'Process')){[Environment]::SetEnvironmentVariable($taskKey,$matches[2].Trim('"').Trim("'"),'Process')}
    }
  }
  $env:OAUTH_FRONTEND_ORIGIN=$siteOrigin
  $env:OAUTH_GOOGLE_REDIRECT_URI='http://localhost:8080/api/auth/oauth/google/callback'
  $env:OAUTH_YANDEX_REDIRECT_URI='http://localhost:8080/api/auth/oauth/yandex/callback'
  $env:SOURCE_COMMIT='local-handouts'
  & (Join-Path $taskRoot 'outputs/handouts-api.exe')
}
exit $LASTEXITCODE
