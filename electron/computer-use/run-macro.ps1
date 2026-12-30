#requires -Version 5.1
<#
  Replay a SAVED computer-use macro WITHOUT the AI model.

  Usage:
    powershell -ExecutionPolicy Bypass -File run-macro.ps1 -Name zapis-notatnika
    powershell -ExecutionPolicy Bypass -File run-macro.ps1 -Name moje-makro -StartDaemon

  Macros live in macros.json next to this script (created by computer_use_script {save:"..."}).
  The cursor daemon must be running (it is while Sir Code is open); -StartDaemon starts it.
#>
param(
  [Parameter(Mandatory = $true)][string]$Name,
  [int]$Port = 57332,
  [switch]$StartDaemon
)

$ErrorActionPreference = "Stop"
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$file = Join-Path $dir "macros.json"

if (-not (Test-Path $file)) { Write-Error "brak pliku makr: $file"; exit 1 }
$data = Get-Content $file -Raw -Encoding UTF8 | ConvertFrom-Json
$macro = $data.macros.$Name
if (-not $macro) {
  $names = ($data.macros.PSObject.Properties.Name -join ", ")
  Write-Error "brak makra '$Name'. Dostępne: $names"
  exit 1
}

function Send-Seq([string]$script) {
  $client = New-Object Net.Sockets.TcpClient("127.0.0.1", $Port)
  $stream = $client.GetStream()
  $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($script))
  $bytes = [Text.Encoding]::UTF8.GetBytes("seq $b64`n")
  $stream.Write($bytes, 0, $bytes.Length)
  $buf = New-Object byte[] 65536
  $n = $stream.Read($buf, 0, $buf.Length)
  $resp = [Text.Encoding]::UTF8.GetString($buf, 0, $n)
  $client.Close()
  return $resp.Trim()
}

try {
  $resp = Send-Seq $macro.script
} catch {
  if ($StartDaemon) {
    Write-Host "Demon kursora nie dziala - uruchamiam..."
    Start-Process powershell.exe -ArgumentList "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $dir "cursor-daemon.ps1"), "-Port", "$Port" -WindowStyle Hidden
    Start-Sleep -Seconds 25
    $resp = Send-Seq $macro.script
  } else {
    Write-Error "Demon kursora nie dziala (port $Port). Uruchom Sir Code albo dodaj -StartDaemon."
    exit 1
  }
}

Write-Host "Makro '$Name': $resp"

# bump the usage counter (write without BOM so the plugin can parse it)
try {
  $macro.uses = [int]$macro.uses + 1
  $json = $data | ConvertTo-Json -Depth 10
  [IO.File]::WriteAllText($file, $json, (New-Object Text.UTF8Encoding($false)))
} catch { }
