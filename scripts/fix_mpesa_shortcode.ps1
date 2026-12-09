$ErrorActionPreference = 'Stop'
$apiDir = 'C:\Users\RACHEL\.gemini\antigravity\scratch\7star-hospitality-os'
$wrangler = 'C:\Users\RACHEL\AppData\Local\npm-cache\_npx\32026684e21afda6\node_modules\wrangler\bin\wrangler.js'

Set-Location $apiDir

function Put-SecretNoNewline($name, $val) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'node'
  $psi.Arguments = "`"$wrangler`" secret put $name"
  $psi.WorkingDirectory = $apiDir
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $p = [System.Diagnostics.Process]::Start($psi)
  $p.StandardInput.Write($val)
  $p.StandardInput.Close()
  $out = $p.StandardOutput.ReadToEnd()
  $err = $p.StandardError.ReadToEnd()
  $p.WaitForExit()
  if ($p.ExitCode -ne 0) {
    Write-Host $out
    Write-Host $err -ForegroundColor Red
    throw "Failed binding $name"
  }
  Write-Host "Bound $name cleanly." -ForegroundColor Green
}

Write-Host '=== Fix Live Safaricom Shortcode / Till / TransactionType / Passkey ===' -ForegroundColor Cyan
Write-Host 'NOTE:' -ForegroundColor Yellow
Write-Host '  - If PAYBILL:  BusinessShortCode = Paybill Number, PartyB = Paybill Number' -ForegroundColor White
Write-Host '  - If BUY GOODS TILL: BusinessShortCode = Store / Head Office Number (NOT the Till!), PartyB = Till Number' -ForegroundColor White

$mode = (Read-Host "`nAccount type — enter 1 for Paybill OR 2 for Buy Goods Till [1/2]").Trim()
if ($mode -ne '1' -and $mode -ne '2') {
  throw 'Please enter 1 (Paybill) or 2 (Buy Goods Till).'
}

$txType = if ($mode -eq '2') { 'CustomerBuyGoodsOnline' } else { 'CustomerPayBillOnline' }

if ($mode -eq '2') {
  $shortCode = (Read-Host 'Enter your LIVE Store / Head Office Number (BusinessShortCode, digits only)').Trim()
  $partyB    = (Read-Host 'Enter your LIVE Buy Goods Till Number (PartyB, digits only)').Trim()
} else {
  $shortCode = (Read-Host 'Enter your LIVE Paybill Number (digits only)').Trim()
  $partyB    = $shortCode
}

if ($shortCode -notmatch '^\d{5,8}$') {
  throw "Invalid ShortCode '$shortCode' — must be 5 to 8 digits with no spaces."
}
if ($partyB -notmatch '^\d{5,8}$') {
  throw "Invalid PartyB '$partyB' — must be 5 to 8 digits with no spaces."
}

Write-Host "`nConfirming config:" -ForegroundColor DarkCyan
Write-Host "  TransactionType:   $txType"
Write-Host "  BusinessShortCode: $shortCode"
Write-Host "  PartyB:            $partyB"

Put-SecretNoNewline 'AGENCY_MPESA_TRANSACTION_TYPE' $txType
Put-SecretNoNewline 'AGENCY_MPESA_SHORTCODE' $shortCode
Put-SecretNoNewline 'AGENCY_MPESA_PARTY_B' $partyB

$rebindPasskey = (Read-Host "`nAlso cleanly re-bind DARAJA_PASSKEY (recommended in case earlier paste had ^V)? [y/n]").Trim().ToLower()
if ($rebindPasskey -eq 'y' -or $rebindPasskey -eq 'yes') {
  Write-Host 'Use RIGHT-CLICK to paste your Live Lipa Na M-Pesa Online Passkey (from Safaricom Go-Live email):' -ForegroundColor Gray
  $pkSec = Read-Host -AsSecureString 'Paste LIVE DARAJA_PASSKEY'
  $bstrPk = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($pkSec)
  try {
    $pk = ([Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstrPk)).Trim().Trim('"').Trim("'")
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstrPk)
  }
  Write-Host "  Passkey length: $($pk.Length) chars"
  if ($pk -match '[\*\x00-\x1F\s]' -or $pk.Length -lt 20) {
    throw 'Passkey looks invalid (contains *, whitespace, ^V, or is too short). Re-run and use RIGHT-CLICK paste.'
  }
  Put-SecretNoNewline 'DARAJA_PASSKEY' $pk
}

Write-Host "`nALL DONE! Retry Tab 1 checkout on https://7starlabs.com/pilot/ right now!" -ForegroundColor Cyan
