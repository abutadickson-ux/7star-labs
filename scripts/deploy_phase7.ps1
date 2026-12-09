$ErrorActionPreference = 'Stop'
$apiDir = 'C:\Users\RACHEL\.gemini\antigravity\scratch\7star-hospitality-os'
$siteDir = 'C:\Users\RACHEL\.gemini\antigravity\brain\0cc91395-6489-4444-9643-d44b39967538\scratch\site_7starlabs'
$wrangler = 'C:\Users\RACHEL\AppData\Local\npm-cache\_npx\32026684e21afda6\node_modules\wrangler\bin\wrangler.js'

if (-not (Test-Path $wrangler)) {
  $wranglerCmd = { param($a) npx.cmd -y wrangler @a }
} else {
  $wranglerCmd = { param($a) node $wrangler @a }
}

Set-Location $apiDir

Write-Host '1/4 Checking Wrangler authentication...' -ForegroundColor Cyan
$who = & $wranglerCmd @('whoami') 2>&1 | Out-String
if ($who -match 'not authenticated') {
  Write-Host 'Opening Cloudflare OAuth login in browser...' -ForegroundColor Yellow
  & $wranglerCmd @('login')
  if ($LASTEXITCODE -ne 0) { throw 'Wrangler login failed.' }
}

Write-Host '2/4 Deploying 7star-os-api Worker (v1.6.0) to Cloudflare Edge...' -ForegroundColor Cyan
& $wranglerCmd @('deploy')
if ($LASTEXITCODE -ne 0) { throw 'Worker deploy failed.' }

Write-Host '3/4 Deploying 7starlabs.com & /pilot/ to Cloudflare Pages (project: 7star-ai)...' -ForegroundColor Cyan
& $wranglerCmd @('pages', 'deploy', $siteDir, '--project-name=7star-ai', '--branch=main', '--commit-dirty=true')
if ($LASTEXITCODE -ne 0) { throw 'Pages deploy failed.' }

Write-Host '4/4 Running non-destructive Phase 7 live verification...' -ForegroundColor Cyan
node "$apiDir\scripts\verify_live_phase7.mjs"
if ($LASTEXITCODE -ne 0) { throw 'Live verification failed.' }
