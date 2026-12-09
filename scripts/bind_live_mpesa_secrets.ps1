$ErrorActionPreference = 'Stop'
$apiDir = 'C:\Users\RACHEL\.gemini\antigravity\scratch\7star-hospitality-os'
$wrangler = 'C:\Users\RACHEL\AppData\Local\npm-cache\_npx\32026684e21afda6\node_modules\wrangler\bin\wrangler.js'

if (-not (Test-Path $wrangler)) {
  $wranglerCmd = { param($a) npx.cmd -y wrangler @a }
} else {
  $wranglerCmd = { param($a) node $wrangler @a }
}

Set-Location $apiDir

Write-Host '=== 7Star Labs — Bind Live Safaricom Production Daraja Secrets ===' -ForegroundColor Cyan
Write-Host 'Secrets go straight to Cloudflare Workers encrypted storage (never saved to disk).' -ForegroundColor Gray

$who = & $wranglerCmd @('whoami') 2>&1 | Out-String
if ($who -match 'not authenticated') {
  Write-Host 'Opening Cloudflare OAuth login...' -ForegroundColor Yellow
  & $wranglerCmd @('login')
  if ($LASTEXITCODE -ne 0) { throw 'Wrangler login failed.' }
}

$mode = Read-Host 'Is your live Safaricom account a (1) Paybill or (2) Buy Goods Till? [1/2]'
$txType = if ($mode.Trim() -eq '2') { 'CustomerBuyGoodsOnline' } else { 'CustomerPayBillOnline' }

$secrets = @(
  @{ Name = 'DARAJA_CONSUMER_KEY';     Hint = 'Live Production App Consumer Key (from developer.safaricom.co.ke)' },
  @{ Name = 'DARAJA_CONSUMER_SECRET';  Hint = 'Live Production App Consumer Secret' },
  @{ Name = 'DARAJA_PASSKEY';          Hint = 'Live Lipa Na M-Pesa Online Passkey (emailed by Safaricom Go-Live)' },
  @{ Name = 'AGENCY_MPESA_SHORTCODE';  Hint = if ($txType -eq 'CustomerBuyGoodsOnline') { 'Head Office / Store Number (BusinessShortCode)' } else { 'Live Paybill Number' } }
)

if ($txType -eq 'CustomerBuyGoodsOnline') {
  $secrets += @{ Name = 'AGENCY_MPESA_PARTY_B'; Hint = 'Live Buy Goods Till Number (PartyB)' }
}

$secrets += @{ Name = 'AGENCY_EXECUTIVE_PIN'; Hint = 'Your chosen Executive CRM PIN for 7starlabs.com/pilot/ Tab 3' }

foreach ($s in $secrets) {
  Write-Host "`nBinding $($s.Name) — $($s.Hint)" -ForegroundColor Green
  & $wranglerCmd @('secret', 'put', $s.Name)
  if ($LASTEXITCODE -ne 0) { throw "Failed to bind $($s.Name)" }
}

Write-Host "`nBinding AGENCY_MPESA_TRANSACTION_TYPE = $txType" -ForegroundColor Green
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = 'node'
$psi.Arguments = "`"$wrangler`" secret put AGENCY_MPESA_TRANSACTION_TYPE"
$psi.WorkingDirectory = $apiDir
$psi.UseShellExecute = $false
$psi.RedirectStandardInput = $true
$p = [System.Diagnostics.Process]::Start($psi)
$p.StandardInput.Write($txType)
$p.StandardInput.Close()
$p.WaitForExit()
if ($p.ExitCode -ne 0) { throw 'Failed to bind AGENCY_MPESA_TRANSACTION_TYPE' }

Write-Host "`nAll live Safaricom production secrets bound cleanly!" -ForegroundColor Cyan
Write-Host 'Next, run scripts\deploy_phase7.ps1 if you have not deployed v1.6.0 yet.' -ForegroundColor Gray
