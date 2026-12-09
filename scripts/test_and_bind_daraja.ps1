$ErrorActionPreference = 'Stop'
$apiDir = 'C:\Users\RACHEL\.gemini\antigravity\scratch\7star-hospitality-os'
$wrangler = 'C:\Users\RACHEL\AppData\Local\npm-cache\_npx\32026684e21afda6\node_modules\wrangler\bin\wrangler.js'

Set-Location $apiDir

Write-Host '=== Verify & Re-Bind Live Safaricom Production Daraja Keys ===' -ForegroundColor Cyan
Write-Host 'Tip: On developer.safaricom.co.ke -> My Apps -> [LIVE Production App] -> KEYS:' -ForegroundColor Gray
Write-Host '     Click the Copy icon (or Show icon first) so you do NOT copy asterisks (****).' -ForegroundColor Gray
Write-Host '     In PowerShell, RIGHT-CLICK to paste (avoid Ctrl+V if it prints ^V).' -ForegroundColor Gray

$ckSec = Read-Host -AsSecureString "`nPaste LIVE Production Consumer Key"
$csSec = Read-Host -AsSecureString 'Paste LIVE Production Consumer Secret'

$bstrCk = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($ckSec)
$bstrCs = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($csSec)
try {
  $ck = ([Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstrCk)).Trim().Trim('"').Trim("'")
  $cs = ([Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstrCs)).Trim().Trim('"').Trim("'")
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstrCk)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstrCs)
}

Write-Host "`nInput diagnostics (secrets NOT printed):" -ForegroundColor DarkCyan
Write-Host "  Consumer Key length:    $($ck.Length) chars"
Write-Host "  Consumer Secret length: $($cs.Length) chars"

if ($ck -match '\*' -or $cs -match '\*') {
  Write-Host 'ERROR: Detected asterisks (*) — you copied a masked field! Click "Show" / Copy button in Daraja Portal first.' -ForegroundColor Red
  exit 1
}
if ($ck -match '[\x00-\x1F\s]' -or $cs -match '[\x00-\x1F\s]') {
  Write-Host 'ERROR: Detected whitespace or control characters (e.g. ^V from Ctrl+V). Use RIGHT-CLICK paste in PowerShell.' -ForegroundColor Red
  exit 1
}
if ($ck.Length -lt 16 -or $cs.Length -lt 16) {
  Write-Host 'ERROR: Key or Secret looks too short (Safaricom Production keys are typically 32-64 characters). Make sure you are not pasting your Shortcode or Passkey here.' -ForegroundColor Red
  exit 1
}

function Test-DarajaPair($baseUrl, $key, $secret) {
  $basic = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("$key`:$secret"))
  try {
    $resp = Invoke-WebRequest -Uri "$baseUrl/oauth/v1/generate?grant_type=client_credentials" -Method Get -Headers @{ Authorization = "Basic $basic"; Accept = 'application/json' } -UseBasicParsing -TimeoutSec 10
    return @{ Ok = ($resp.StatusCode -eq 200); Status = $resp.StatusCode; HasToken = ($resp.Content -match 'access_token') }
  } catch {
    $code = 0
    if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
    return @{ Ok = $false; Status = $code; HasToken = $false }
  }
}

Write-Host "`n1) Testing normal order against LIVE Safaricom (https://api.safaricom.co.ke)..." -ForegroundColor Yellow
$prod = Test-DarajaPair 'https://api.safaricom.co.ke' $ck $cs

if (-not ($prod.Ok -and $prod.HasToken)) {
  Write-Host "   Normal order failed (HTTP $($prod.Status)). Checking swapped order..." -ForegroundColor Yellow
  $swapped = Test-DarajaPair 'https://api.safaricom.co.ke' $cs $ck
  if ($swapped.Ok -and $swapped.HasToken) {
    Write-Host '   DETECTED: Consumer Key & Consumer Secret were SWAPPED — auto-correcting!' -ForegroundColor Green
    $tmp = $ck; $ck = $cs; $cs = $tmp
    $prod = $swapped
  }
}

if (-not ($prod.Ok -and $prod.HasToken)) {
  $sb = Test-DarajaPair 'https://sandbox.safaricom.co.ke' $ck $cs
  if ($sb.Ok -and $sb.HasToken) {
    Write-Host 'DETECTED: These are SANDBOX keys (they worked on sandbox.safaricom.co.ke, not api.safaricom.co.ke)!' -ForegroundColor Magenta
  } else {
    Write-Host "`nFAIL: Safaricom rejected these credentials on Production (HTTP $($prod.Status))." -ForegroundColor Red
    Write-Host 'Check on https://developer.safaricom.co.ke -> My Apps:' -ForegroundColor White
    Write-Host '  1. Open your LIVE PRODUCTION app (NOT Sandbox) and verify status is "Approved" (green).' -ForegroundColor White
    Write-Host '  2. Under "APIs" / Products, confirm "M-Pesa Express / Lipa Na M-Pesa Online" is Approved.' -ForegroundColor White
    Write-Host '  3. Click the Copy button next to Consumer Key (~48 chars) and Consumer Secret (~64 chars).' -ForegroundColor White
  }
  exit 1
}

Write-Host 'PASS: Live Safaricom Production OAuth returned HTTP 200 + valid access_token!' -ForegroundColor Green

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
  Write-Host "Bound $name cleanly (exact bytes, no trailing newline)." -ForegroundColor Green
}

Put-SecretNoNewline 'DARAJA_CONSUMER_KEY' $ck
Put-SecretNoNewline 'DARAJA_CONSUMER_SECRET' $cs

Write-Host "`nDONE! Live Production Daraja OAuth is verified and bound on Cloudflare Workers." -ForegroundColor Cyan
Write-Host 'Retry Tab 1 checkout on https://7starlabs.com/pilot/ now!' -ForegroundColor White
