# Starts Sir Code: the local dev server (only if it is not already running) and the
# Electron window. The database is Cloudflare's local D1, created automatically
# under .wrangler\state, so nothing has to be installed or signed in to.

$ErrorActionPreference = 'Stop'
$project = $PSScriptRoot

function Test-SirCodeServer {
    # curl ships with Windows and answers in milliseconds; Invoke-WebRequest's
    # first request in a fresh process can take seconds and trip the timeout.
    & curl.exe --silent --output NUL --max-time 3 'http://127.0.0.1:5173/api/health' 2>$null
    return $LASTEXITCODE -eq 0
}

function Show-SirCodeWindow($process) {
    $signature = @'
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
'@
    $native = Add-Type -MemberDefinition $signature -Name SirCodeWindow -Namespace Native -PassThru
    $handle = $process.MainWindowHandle
    if ($handle -ne [IntPtr]::Zero) {
        $native::ShowWindow($handle, 9) | Out-Null
        $native::SetForegroundWindow($handle) | Out-Null
    } else {
        # Some Electron builds do not expose a handle to Get-Process.
        (New-Object -ComObject WScript.Shell).AppActivate($process.Id) | Out-Null
    }
}

function Stop-SirCodeProcesses {
    # A leftover Electron process holds the single-instance lock, and a process
    # without a window would make a new launch quit without showing anything.
    Get-Process -Name electron -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -like "$project*" } |
        Stop-Process -Force
    Start-Sleep -Milliseconds 800
}

$window = Get-Process -Name electron -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowTitle -like 'Sir Code*' } |
    Select-Object -First 1

# An app window that is already open and connected: just bring it to the front.
if ($window -and (Test-SirCodeServer)) {
    Show-SirCodeWindow $window
    Write-Host 'Sir Code is already running - window brought to the front.'
    exit 0
}

# A window whose server is gone shows an error page; restart it cleanly.
if ($window) {
    Write-Host 'Sir Code is open but its server is down - restarting both.'
    Stop-SirCodeProcesses
}

if (-not (Test-SirCodeServer)) {
    Write-Host 'Starting the local server (bun run dev)...'
    Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', 'bun run dev' -WorkingDirectory $project -WindowStyle Minimized | Out-Null
    # The first start can re-optimise Vite dependencies, which takes a while.
    $deadline = (Get-Date).AddSeconds(180)
    while (-not (Test-SirCodeServer)) {
        if ((Get-Date) -gt $deadline) {
            throw "The local server did not start in 180 seconds. Run 'bun run dev' in $project to see the error."
        }
        Write-Host '.' -NoNewline
        Start-Sleep -Milliseconds 1000
    }
    Write-Host ''
    Write-Host 'Server is up.'
} else {
    Write-Host 'Server is already running.'
}

Write-Host 'Starting Sir Code...'
# Launch Electron directly: a console window started minimised would pass that
# state to the app window, which then paints blank until it is restored.
$electron = Join-Path $project 'node_modules\electron\dist\electron.exe'
Start-Process -FilePath $electron -ArgumentList 'electron/main.mjs' -WorkingDirectory $project | Out-Null
Start-Sleep -Seconds 6

$window = Get-Process -Name electron -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowTitle -like 'Sir Code*' } |
    Select-Object -First 1
if ($window) {
    Write-Host 'Sir Code is running.'
} else {
    Write-Host 'Sir Code was started but its window did not appear yet. Check the Electron console if it stays missing.'
}
