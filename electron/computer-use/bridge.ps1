param()

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
try { [Console]::InputEncoding = [System.Text.Encoding]::UTF8 } catch {}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class Native {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO {
    public int cbSize; public int flags;
    public IntPtr hwndActive; public IntPtr hwndFocus; public IntPtr hwndCapture;
    public IntPtr hwndMenuOwner; public IntPtr hwndMoveSize; public IntPtr hwndCaret;
    public RECT rcCaret;
  }
  [DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint idThread, ref GUITHREADINFO lpgui);
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLengthW(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int x, int y, int w, int h, bool repaint);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "PostMessageW")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("advapi32.dll", SetLastError = true)] public static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll", SetLastError = true)] public static extern bool GetTokenInformation(IntPtr token, int cls, IntPtr info, int len, out int retLen);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short VkKeyScanW(char ch);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public HARDWAREINPUT hi; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }

  public static void SendKey(ushort vk, ushort scan, uint flags) {
    INPUT input = new INPUT();
    input.type = 1;
    input.u.ki.wVk = vk;
    input.u.ki.wScan = scan;
    input.u.ki.dwFlags = flags;
    input.u.ki.time = 0;
    input.u.ki.dwExtraInfo = IntPtr.Zero;
    SendInput(1, new INPUT[] { input }, Marshal.SizeOf(typeof(INPUT)));
  }
  // KEYEVENTF_UNICODE = 0x0004, KEYEVENTF_KEYUP = 0x0002
  public static void TypeChar(char c) { SendKey(0, (ushort)c, 0x0004); SendKey(0, (ushort)c, 0x0006); }
  public static void KeyDown(ushort vk) { SendKey(vk, 0, 0x0000); }
  public static void KeyUp(ushort vk) { SendKey(vk, 0, 0x0002); }
  public static short VkKey(char c) { return VkKeyScanW(c); }
}
"@

# Per-monitor DPI awareness v2 so screen/window coordinates are true physical pixels
# on mixed-DPI desktops (system-DPI awareness reports scaled coordinates per monitor).
try { [Native]::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null } catch { }
try { [Native]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null } catch { }
try { [Native]::SetProcessDPIAware() | Out-Null } catch { }   # fallback for older Windows

$script:Screens = [System.Windows.Forms.Screen]::AllScreens

function Get-MonitorIndex([Native+RECT]$rect) {
  $cx = [int](($rect.Left + $rect.Right) / 2)
  $cy = [int](($rect.Top + $rect.Bottom) / 2)
  for ($i = 0; $i -lt $script:Screens.Count; $i++) {
    $b = $script:Screens[$i].Bounds
    if ($cx -ge $b.X -and $cx -lt ($b.X + $b.Width) -and $cy -ge $b.Y -and $cy -lt ($b.Y + $b.Height)) { return $i }
  }
  return 0
}

function Get-WindowList() {
  $result = New-Object System.Collections.ArrayList
  $fg = [Native]::GetForegroundWindow()
  $callback = [Native+EnumWindowsProc]{
    param([IntPtr]$hwnd, [IntPtr]$lparam)
    if (-not [Native]::IsWindowVisible($hwnd)) { return $true }
    $len = [Native]::GetWindowTextLengthW($hwnd)
    if ($len -le 0) { return $true }
    $sb = New-Object System.Text.StringBuilder ($len + 1)
    [void][Native]::GetWindowTextW($hwnd, $sb, $sb.Capacity)
    $title = $sb.ToString()
    if ([string]::IsNullOrWhiteSpace($title)) { return $true }
    $rect = New-Object Native+RECT
    [void][Native]::GetWindowRect($hwnd, [ref]$rect)
    $w = $rect.Right - $rect.Left
    $h = $rect.Bottom - $rect.Top
    if ($w -le 0 -or $h -le 0) { return $true }
    $procId = 0
    [void][Native]::GetWindowThreadProcessId($hwnd, [ref]$procId)
    $proc = ""
    try { $proc = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch {}
    $state = "normal"
    if ([Native]::IsIconic($hwnd)) { $state = "minimized" } elseif ([Native]::IsZoomed($hwnd)) { $state = "maximized" }
    [void]$result.Add([pscustomobject]@{
      id      = $hwnd.ToInt64()
      title   = $title
      process = $proc
      pid     = [int]$procId
      x       = $rect.Left
      y       = $rect.Top
      w       = $w
      h       = $h
      state   = $state
      monitor = (Get-MonitorIndex $rect)
      focused = ($hwnd -eq $fg)
    })
    return $true
  }
  [void][Native]::EnumWindows($callback, [IntPtr]::Zero)
  return $result
}

function Select-Windows($query) {
  $all = Get-WindowList
  if ([string]::IsNullOrWhiteSpace($query)) { return $all }
  $q = [string]$query
  return @($all | Where-Object {
    ($_.title.IndexOf($q, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -or
    ($_.process.IndexOf($q, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
  })
}

function Resolve-Window($selector) {
  if ($null -eq $selector -or [string]::IsNullOrWhiteSpace([string]$selector)) {
    return @{ ok = $false; error = "window id or title is required" }
  }
  $s = ([string]$selector).Trim()
  $all = Get-WindowList
  if ($s -match '^\d+$') {
    $target = [int64]$s
    $hit = @($all | Where-Object { $_.id -eq $target })
    if ($hit.Count -eq 1) { return @{ ok = $true; window = $hit[0] } }
    return @{ ok = $false; error = "no window with id $s" }
  }
  if ($s -match '^0x[0-9a-fA-F]+$') {
    $target = [Convert]::ToInt64($s.Substring(2), 16)
    $hit = @($all | Where-Object { $_.id -eq $target })
    if ($hit.Count -eq 1) { return @{ ok = $true; window = $hit[0] } }
    return @{ ok = $false; error = "no window with id $s" }
  }
  $hits = @($all | Where-Object {
    ($_.title.IndexOf($s, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -or
    ($_.process.IndexOf($s, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
  })
  if ($hits.Count -eq 1) { return @{ ok = $true; window = $hits[0] } }
  if ($hits.Count -eq 0) { return @{ ok = $false; error = "no window matching '$s'" } }
  return @{ ok = $false; error = "multiple windows match '$s'"; candidates = $hits }
}

function Get-Apps {
  $apps = @{}
  try {
    foreach ($p in Get-Process) {
      try {
        if ($p.MainWindowHandle -eq 0) { continue }
        $key = "proc:" + $p.ProcessName
        if (-not $apps.ContainsKey($key)) {
          $apps[$key] = @{ id = $p.ProcessName; name = $p.ProcessName; running = $true; pid = $p.Id; windows = 0 }
        }
        $apps[$key].windows++
      } catch {}
    }
  } catch {}
  try {
    foreach ($a in @(Get-StartApps)) {
      $id = [string]$a.AppID
      if ([string]::IsNullOrWhiteSpace($id)) { continue }
      $key = "app:" + $id
      if ($apps.ContainsKey($key)) { continue }
      $apps[$key] = @{ id = $id; name = [string]$a.Name; running = $false; windows = 0 }
    }
  } catch {}
  return @($apps.Values | Sort-Object name)
}

function Start-App($app) {
  $a = [string]$app
  if ([string]::IsNullOrWhiteSpace($a)) { throw "app is required" }
  if ($a -match '\.exe$') {
    Start-Process -FilePath $a
    return @{ app = $a; launched = $true }
  }
  Start-Process "explorer.exe" -ArgumentList "shell:AppsFolder\$a"
  return @{ app = $a; launched = $true }
}

function Invoke-WindowAction($req) {
  $action = [string]$req.action
  $all = Get-WindowList

  if ($action -eq "list") {
    $list = $all
    if ($req.query) {
      $q = [string]$req.query
      $list = @($list | Where-Object {
        ($_.title.IndexOf($q, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -or
        ($_.process.IndexOf($q, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
      })
    }
    $limit = 100
    if ($req.limit) { $limit = [int]$req.limit }
    return @{ windows = @($list | Select-Object -First $limit) }
  }

  if ($action -eq "apps") {
    return @{ apps = @(Get-Apps) }
  }

  if ($action -eq "launch") {
    return (Start-App $req.app)
  }

  if ($action -eq "tile" -or $action -eq "cascade" -or $action -eq "stack") {
    $targets = @()
    if ($req.windows) {
      foreach ($sel in @($req.windows)) {
        $res = Resolve-Window $sel
        if ($res.ok) { $targets += $res.window } else { return @{ ok = $false; error = $res.error; candidates = $res.candidates } }
      }
    } else {
      $pool = $all | Where-Object { $_.state -ne "minimized" }
      if ($req.query) { $pool = $pool | Where-Object { $_.title.IndexOf([string]$req.query, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } }
      foreach ($win in @($pool)) { $targets += [pscustomobject]@{ id = $win.id; title = $win.title; x = $win.x; y = $win.y; w = $win.w; h = $win.h; monitor = $win.monitor } }
    }
    if ($targets.Count -eq 0) { return @{ ok = $false; error = "no windows to arrange" } }

    $monitor = 0
    if ($req.monitor -ne $null) { $monitor = [int]$req.monitor } elseif ($targets.Count -gt 0) { $monitor = [int]$targets[0].monitor }
    if ($monitor -lt 0 -or $monitor -ge $script:Screens.Count) { $monitor = 0 }
    $wa = $script:Screens[$monitor].WorkingArea

    if ($action -eq "tile") {
      $n = $targets.Count
      $cols = 1; $rows = 1
      if ($req.grid -and ([string]$req.grid) -match '^(\d+)\s*[xX]\s*(\d+)$') {
        $cols = [int]$Matches[1]; $rows = [int]$Matches[2]
      } elseif ($n -le 1) { $cols = 1; $rows = 1 }
      elseif ($n -eq 2) { $cols = 2; $rows = 1 }
      elseif ($n -le 4) { $cols = 2; $rows = 2 }
      elseif ($n -le 6) { $cols = 3; $rows = 2 }
      elseif ($n -le 9) { $cols = 3; $rows = 3 }
      else { $cols = 4; $rows = [int][math]::Ceiling($n / 4.0) }
      $cw = [int]($wa.Width / $cols)
      $ch = [int]($wa.Height / $rows)
      for ($i = 0; $i -lt $n; $i++) {
        $col = $i % $cols
        $row = [int][math]::Floor($i / $cols)
        $hwnd = [IntPtr][int64]$targets[$i].id
        [void][Native]::ShowWindow($hwnd, 9)
        [void][Native]::MoveWindow($hwnd, $wa.X + ($col * $cw), $wa.Y + ($row * $ch), $cw, $ch, $true)
      }
      return @{ arranged = $n; mode = "tile"; grid = "$($cols)x$($rows)"; monitor = $monitor; bounds = @{ x = $wa.X; y = $wa.Y; w = $wa.Width; h = $wa.Height } }
    }

    if ($action -eq "cascade") {
      $offset = 40
      $cw = [int]($wa.Width * 0.6)
      $ch = [int]($wa.Height * 0.6)
      for ($i = 0; $i -lt $targets.Count; $i++) {
        $hwnd = [IntPtr][int64]$targets[$i].id
        [void][Native]::ShowWindow($hwnd, 9)
        [void][Native]::MoveWindow($hwnd, $wa.X + ($i * $offset), $wa.Y + ($i * $offset), $cw, $ch, $true)
      }
      return @{ arranged = $targets.Count; mode = "cascade"; monitor = $monitor }
    }

    foreach ($t in $targets) {
      $hwnd = [IntPtr][int64]$t.id
      [void][Native]::ShowWindow($hwnd, 9)
      [void][Native]::MoveWindow($hwnd, $wa.X, $wa.Y, $wa.Width, $wa.Height, $true)
    }
    return @{ arranged = $targets.Count; mode = "stack"; monitor = $monitor }
  }

  if ($action -eq "swap") {
    $a = Resolve-Window $req.window
    if (-not $a.ok) { return $a }
    $b = Resolve-Window $req.other
    if (-not $b.ok) { return $b }
    $ha = [IntPtr][int64]$a.window.id
    $hb = [IntPtr][int64]$b.window.id
    $ra = New-Object Native+RECT
    $rb = New-Object Native+RECT
    [void][Native]::GetWindowRect($ha, [ref]$ra)
    [void][Native]::GetWindowRect($hb, [ref]$rb)
    [void][Native]::ShowWindow($ha, 9)
    [void][Native]::ShowWindow($hb, 9)
    [void][Native]::MoveWindow($ha, $rb.Left, $rb.Top, ($rb.Right - $rb.Left), ($rb.Bottom - $rb.Top), $true)
    [void][Native]::MoveWindow($hb, $ra.Left, $ra.Top, ($ra.Right - $ra.Left), ($ra.Bottom - $ra.Top), $true)
    return @{ swapped = @("$($a.window.title)", "$($b.window.title)") }
  }

  $resolved = Resolve-Window $req.window
  if (-not $resolved.ok) { return $resolved }
  $win = $resolved.window
  $hwnd = [IntPtr][int64]$win.id

  switch ($action) {
    "focus" {
      [void][Native]::ShowWindow($hwnd, 9)
      [void][Native]::BringWindowToTop($hwnd)
      $ok = [Native]::SetForegroundWindow($hwnd)
      return @{ window = $win.title; result = "focus"; focused = [bool]$ok }
    }
    "minimize" {
      [void][Native]::ShowWindow($hwnd, 6)
      return @{ window = $win.title; result = "minimized" }
    }
    "maximize" {
      [void][Native]::ShowWindow($hwnd, 3)
      return @{ window = $win.title; result = "maximized" }
    }
    "restore" {
      [void][Native]::ShowWindow($hwnd, 9)
      return @{ window = $win.title; result = "restored" }
    }
    "move" {
      $x = $win.x; $y = $win.y; $w = $win.w; $h = $win.h
      if ($req.x -ne $null) { $x = [int]$req.x }
      if ($req.y -ne $null) { $y = [int]$req.y }
      [void][Native]::MoveWindow($hwnd, $x, $y, $w, $h, $true)
      return @{ window = $win.title; result = "moved"; x = $x; y = $y; w = $w; h = $h }
    }
    "resize" {
      $x = $win.x; $y = $win.y; $w = $win.w; $h = $win.h
      if ($req.w -ne $null) { $w = [int]$req.w }
      if ($req.h -ne $null) { $h = [int]$req.h }
      [void][Native]::MoveWindow($hwnd, $x, $y, $w, $h, $true)
      return @{ window = $win.title; result = "resized"; x = $x; y = $y; w = $w; h = $h }
    }
    "set_bounds" {
      $x = $win.x; $y = $win.y; $w = $win.w; $h = $win.h
      if ($req.x -ne $null) { $x = [int]$req.x }
      if ($req.y -ne $null) { $y = [int]$req.y }
      if ($req.w -ne $null) { $w = [int]$req.w }
      if ($req.h -ne $null) { $h = [int]$req.h }
      [void][Native]::MoveWindow($hwnd, $x, $y, $w, $h, $true)
      return @{ window = $win.title; result = "bounds set"; x = $x; y = $y; w = $w; h = $h }
    }
    "topmost_on" {
      [void][Native]::SetWindowPos($hwnd, [IntPtr](-1), 0, 0, 0, 0, 0x0013)
      return @{ window = $win.title; result = "topmost on" }
    }
    "topmost_off" {
      [void][Native]::SetWindowPos($hwnd, [IntPtr](-2), 0, 0, 0, 0, 0x0013)
      return @{ window = $win.title; result = "topmost off" }
    }
    "bring_to_front" {
      [void][Native]::SetWindowPos($hwnd, [IntPtr]::Zero, 0, 0, 0, 0, 0x0013)
      [void][Native]::BringWindowToTop($hwnd)
      return @{ window = $win.title; result = "brought to front" }
    }
    "send_to_back" {
      [void][Native]::SetWindowPos($hwnd, [IntPtr]1, 0, 0, 0, 0, 0x0013)
      return @{ window = $win.title; result = "sent to back" }
    }
    "move_to_monitor" {
      $monitor = [int]$req.monitor
      if ($monitor -lt 0 -or $monitor -ge $script:Screens.Count) { $monitor = 0 }
      $wa = $script:Screens[$monitor].WorkingArea
      $w = [int]($wa.Width * 0.8)
      $h = [int]($wa.Height * 0.8)
      $x = $wa.X + [int](($wa.Width - $w) / 2)
      $y = $wa.Y + [int](($wa.Height - $h) / 2)
      [void][Native]::ShowWindow($hwnd, 9)
      [void][Native]::MoveWindow($hwnd, $x, $y, $w, $h, $true)
      return @{ window = $win.title; result = "moved to monitor"; monitor = $monitor; x = $x; y = $y; w = $w; h = $h }
    }
    "close" {
      [void][Native]::PostMessage($hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
      return @{ window = $win.title; result = "close requested" }
    }
    default { return @{ ok = $false; error = "unknown window action '$action'" } }
  }
}

function Get-KeyInfo([string]$name) {
  $n = $name.Trim().ToLower()
  $named = @{
    "enter" = 0x0D; "return" = 0x0D; "tab" = 0x09; "space" = 0x20;
    "backspace" = 0x08; "bksp" = 0x08; "delete" = 0x2E; "del" = 0x2E;
    "esc" = 0x1B; "escape" = 0x1B; "up" = 0x26; "down" = 0x28; "left" = 0x25; "right" = 0x27;
    "home" = 0x24; "end" = 0x23; "pageup" = 0x21; "pgup" = 0x21; "pagedown" = 0x22; "pgdn" = 0x22;
    "insert" = 0x2D; "ins" = 0x2D; "printscreen" = 0x2C; "prtsc" = 0x2C;
    "capslock" = 0x14; "numlock" = 0x90; "scrolllock" = 0x91; "pause" = 0x13;
    "ctrl" = 0x11; "control" = 0x11; "alt" = 0x12; "shift" = 0x10;
    "win" = 0x5B; "lwin" = 0x5B; "rwin" = 0x5C; "cmd" = 0x5B; "meta" = 0x5B; "apps" = 0x5D; "menu" = 0x5D;
    "plus" = 0xBB; "minus" = 0xBD; "comma" = 0xBC; "period" = 0xBE; "dot" = 0xBE; "slash" = 0xBF;
    "semicolon" = 0xBA; "quote" = 0xDE; "backslash" = 0xDC; "bracketleft" = 0xDB; "bracketright" = 0xDD;
    "grave" = 0xC0; "backtick" = 0xC0
  }
  if ($named.ContainsKey($n)) { return @{ vk = $named[$n]; shift = $false } }
  if ($n -match '^f([1-9]|1[0-9]|2[0-4])$') { return @{ vk = (0x70 + ([int]$Matches[1] - 1)); shift = $false } }
  if ($n.Length -eq 1) {
    $info = [Native]::VkKey([char]$n[0])
    if ($info -eq -1) { throw "unknown key '$name'" }
    return @{ vk = ($info -band 0xFF); shift = (((($info -shr 8) -band 1)) -ne 0) }
  }
  throw "unknown key '$name'"
}

function Send-KeyPress([int]$vk, [int]$delay) {
  [Native]::KeyDown([uint16]$vk)
  Start-Sleep -Milliseconds 20
  [Native]::KeyUp([uint16]$vk)
  Start-Sleep -Milliseconds $delay
}

function Send-Combo([string]$combo, [int]$delay) {
  $parts = @($combo.Split('+') | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne "" })
  if ($parts.Count -eq 0) { throw "empty key combo" }
  $keyName = $parts[$parts.Count - 1]
  $modVks = @()
  if ($parts.Count -gt 1) {
    foreach ($m in $parts[0..($parts.Count - 2)]) {
      $ml = $m.ToLower()
      switch ($ml) {
        "ctrl" { $modVks += 0x11 }
        "control" { $modVks += 0x11 }
        "alt" { $modVks += 0x12 }
        "shift" { $modVks += 0x10 }
        "win" { $modVks += 0x5B }
        "cmd" { $modVks += 0x5B }
        "meta" { $modVks += 0x5B }
        default { throw "unknown modifier '$m' in '$combo'" }
      }
    }
  }
  $info = Get-KeyInfo $keyName
  foreach ($vk in $modVks) { [Native]::KeyDown([uint16]$vk); Start-Sleep -Milliseconds 15 }
  $extraShift = $false
  if ($info.shift -and -not ($modVks -contains 0x10)) {
    $extraShift = $true
    [Native]::KeyDown([uint16]0x10)
    Start-Sleep -Milliseconds 15
  }
  [Native]::KeyDown([uint16]$info.vk)
  Start-Sleep -Milliseconds 30
  [Native]::KeyUp([uint16]$info.vk)
  if ($extraShift) {
    Start-Sleep -Milliseconds 15
    [Native]::KeyUp([uint16]0x10)
  }
  for ($i = $modVks.Count - 1; $i -ge 0; $i--) {
    Start-Sleep -Milliseconds 15
    [Native]::KeyUp([uint16]$modVks[$i])
  }
  Start-Sleep -Milliseconds $delay
}

function Post-KeyTo([IntPtr]$hwnd, [int]$vk, [bool]$down) {
  $msg = 0x0101
  if ($down) { $msg = 0x0100 }
  [void][Native]::PostMessage($hwnd, $msg, [IntPtr]$vk, [IntPtr]1)
}

function Post-KeyPressTo([IntPtr]$hwnd, [int]$vk, [int]$delay) {
  Post-KeyTo $hwnd $vk $true
  Start-Sleep -Milliseconds 20
  Post-KeyTo $hwnd $vk $false
  Start-Sleep -Milliseconds $delay
}

function Post-CharTo([IntPtr]$hwnd, [char]$ch, [int]$delay) {
  # Text: post only WM_CHAR (the target's message loop would synthesize extra
  # WM_CHARs from a posted WM_KEYDOWN via TranslateMessage).
  [void][Native]::PostMessage($hwnd, 0x0102, [IntPtr][int]$ch, [IntPtr]1)
  Start-Sleep -Milliseconds $delay
}

function Post-ComboTo([IntPtr]$hwnd, [string]$combo, [int]$delay) {
  $parts = @($combo.Split('+') | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne "" })
  if ($parts.Count -eq 0) { throw "empty key combo" }
  $keyName = $parts[$parts.Count - 1]
  $modVks = @()
  if ($parts.Count -gt 1) {
    foreach ($m in $parts[0..($parts.Count - 2)]) {
      $ml = $m.ToLower()
      switch ($ml) {
        "ctrl" { $modVks += 0x11 }
        "control" { $modVks += 0x11 }
        "alt" { $modVks += 0x12 }
        "shift" { $modVks += 0x10 }
        "win" { $modVks += 0x5B }
        "cmd" { $modVks += 0x5B }
        "meta" { $modVks += 0x5B }
        default { throw "unknown modifier '$m' in '$combo'" }
      }
    }
  }
  $info = Get-KeyInfo $keyName
  foreach ($vk in $modVks) { Post-KeyTo $hwnd $vk $true; Start-Sleep -Milliseconds 15 }
  Post-KeyTo $hwnd $info.vk $true
  Start-Sleep -Milliseconds 30
  Post-KeyTo $hwnd $info.vk $false
  for ($i = $modVks.Count - 1; $i -ge 0; $i--) { Start-Sleep -Milliseconds 15; Post-KeyTo $hwnd $modVks[$i] $false }
  Start-Sleep -Milliseconds $delay
}

function Get-ComputerUseMode {
  try {
    $client = New-Object Net.Sockets.TcpClient
    $client.Connect("127.0.0.1", 57331)
    $stream = $client.GetStream()
    $bytes = [Text.Encoding]::ASCII.GetBytes("mode`n")
    $stream.Write($bytes, 0, $bytes.Length)
    Start-Sleep -Milliseconds 200
    $buf = New-Object byte[] 256
    $n = $stream.Read($buf, 0, $buf.Length)
    $resp = [Text.Encoding]::ASCII.GetString($buf, 0, $n)
    $client.Close()
    if ($resp -match "mode=(\w+)") { return $Matches[1] }
  } catch { }
  return "normal"
}

function Invoke-Keyboard($req) {
  $mode = "auto"
  if ($req.mode) { $mode = [string]$req.mode }
  $focusFirst = ($req.focus -eq $true) -or ($mode -eq "focus")
  $targeted = $false
  $targetHwnd = [IntPtr]::Zero
  $foreground = $null

  if ($req.window) {
    $resolved = Resolve-Window $req.window
    if (-not $resolved.ok) { return $resolved }
    $targetHwnd = [IntPtr][int64]$resolved.window.id
    if ($focusFirst) {
      $ok = $false
      for ($i = 0; $i -lt 20; $i++) {
        [Native]::KeyDown([uint16]0x12); Start-Sleep -Milliseconds 20; [Native]::KeyUp([uint16]0x12)
        [void][Native]::BringWindowToTop($targetHwnd)
        [void][Native]::SetForegroundWindow($targetHwnd)
        Start-Sleep -Milliseconds 100
        if ([Native]::GetForegroundWindow() -eq $targetHwnd) { $ok = $true; break }
      }
      $foreground = $ok
      Start-Sleep -Milliseconds 150
    } else {
      # Targeted delivery: post messages straight to the window, no focus, no disturbance.
      $targeted = $true
      $foreground = $false
      # Posted WM_CHAR must go to the control that would receive keyboard input
      # (e.g. the edit control inside a window), not the top-level frame.
      try {
        $pid2 = 0
        $threadId = [Native]::GetWindowThreadProcessId($targetHwnd, [ref]$pid2)
        $gti = New-Object Native+GUITHREADINFO
        $gti.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($gti)
        if ([Native]::GetGUIThreadInfo([uint32]$threadId, [ref]$gti)) {
          if ($gti.hwndFocus -ne [IntPtr]::Zero) { $targetHwnd = $gti.hwndFocus }
        }
      } catch { }
    }
  } elseif ($mode -eq "targeted") {
    return @{ ok = $false; error = "tryb 'targeted' wymaga podania 'window'" }
  }

  $delay = 25
  if ($req.delay -ne $null) { $delay = [int]$req.delay }
  $pressDelay = 60
  if ($req.press_delay -ne $null) { $pressDelay = [int]$req.press_delay }
  $action = [string]$req.action

  if ($req.dry_run) {
    $keysPreview = @()
    if ($req.key) { $keysPreview += [string]$req.key }
    if ($req.keys) { foreach ($k in @($req.keys)) { $keysPreview += [string]$k } }
    $invalid = @()
    foreach ($combo in $keysPreview) {
      try {
        $parts = @($combo.Split('+') | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne "" })
        if ($parts.Count -eq 0) { throw "empty combo" }
        [void](Get-KeyInfo $parts[$parts.Count - 1])
      } catch {
        $invalid += "$combo ($($_.Exception.Message))"
      }
    }
    $delivery = "sendinput"
    if ($targeted) { $delivery = "targeted" }
    return @{ action = $action; dry_run = $true; received_text = [string]$req.text; received_keys = $keysPreview; invalid_keys = $invalid; delay = $delay; press_delay = $pressDelay; delivery = $delivery }
  }

  $delivery = "sendinput"
  if ($targeted) { $delivery = "targeted" }

  $cuMode = Get-ComputerUseMode
  if ($cuMode -ne "computer") {
    return @{ ok = $false; error = "BRAK UPRAWNIEN: tryb 'computer use' jest WYLACZONY. Wlacz go komputerowo (computer_use_mode { action: 'on' }), aby uzywac klawiatury. Na ekranie pojawi sie wtedy informacja, ze agent uzywa komputera." }
  }

  if ($action -eq "type") {
    $text = [string]$req.text
    if ([string]::IsNullOrEmpty($text)) { return @{ ok = $false; error = "text is required for action=type" } }
    $chars = 0
    foreach ($ch in $text.ToCharArray()) {
      if ($targeted) {
        if ($ch -eq "`n") { Post-KeyPressTo $targetHwnd 0x0D $delay }
        elseif ($ch -eq "`t") { Post-KeyPressTo $targetHwnd 0x09 $delay }
        elseif ($ch -eq "`r") { }
        else { Post-CharTo $targetHwnd $ch $delay; $chars++ }
      } else {
        if ($ch -eq "`n") { Send-KeyPress 0x0D $delay }
        elseif ($ch -eq "`t") { Send-KeyPress 0x09 $delay }
        elseif ($ch -eq "`r") { }
        else { [Native]::TypeChar($ch); $chars++; Start-Sleep -Milliseconds $delay }
      }
    }
    $submitted = $false
    if ($req.submit) {
      Start-Sleep -Milliseconds $pressDelay
      if ($targeted) { Post-KeyPressTo $targetHwnd 0x0D $pressDelay } else { Send-KeyPress 0x0D $pressDelay }
      $submitted = $true
    }
    return @{ action = "type"; chars = $chars; submitted = $submitted; delay = $delay; delivery = $delivery; foreground = $foreground }
  }

  if ($action -eq "keys") {
    $list = @()
    if ($req.key) { $list += [string]$req.key }
    if ($req.keys) { foreach ($k in @($req.keys)) { $list += [string]$k } }
    if ($list.Count -eq 0) { return @{ ok = $false; error = "keys (or key) is required for action=keys" } }
    $repeat = 1
    if ($req.repeat -ne $null) { $repeat = [int]$req.repeat }
    if ($repeat -lt 1) { $repeat = 1 }
    $sent = 0
    for ($r = 0; $r -lt $repeat; $r++) {
      foreach ($combo in $list) {
        if ($targeted) { Post-ComboTo $targetHwnd $combo $pressDelay } else { Send-Combo $combo $pressDelay }
        $sent++
      }
    }
    return @{ action = "keys"; keys = $list; repeat = $repeat; sent = $sent; press_delay = $pressDelay; delivery = $delivery; foreground = $foreground }
  }

  return @{ ok = $false; error = "unknown keyboard action '$action'" }
}

function Test-BitmapDetail($bmp) {
  # blank capture? -> one quantized colour covering >=85% of the CLIENT area
  # (WinUI/UWP windows render only the title bar through PrintWindow, so the
  #  title bar alone must not count as "content").
  try {
    $counts = @{}
    $total = 0
    $x0 = [int]($bmp.Width * 0.05); $x1 = [int]($bmp.Width * 0.95)
    $y0 = [int]($bmp.Height * 0.12); $y1 = [int]($bmp.Height * 0.95)
    $step = [Math]::Max(4, [int]($bmp.Width / 100))
    for ($y = $y0; $y -lt $y1; $y += $step) {
      for ($x = $x0; $x -lt $x1; $x += $step) {
        $c = $bmp.GetPixel($x, $y)
        $k = "$(($c.R -shr 4)),$(($c.G -shr 4)),$(($c.B -shr 4))"
        if ($counts.ContainsKey($k)) { $counts[$k] = $counts[$k] + 1 } else { $counts[$k] = 1 }
        $total++
      }
    }
    $max = ($counts.Values | Measure-Object -Maximum).Maximum
    return (($max / [Math]::Max(1, $total)) -lt 0.85)
  } catch { return $true }
}

function Test-WindowOnTop($hwnd) {
  try {
    $r = New-Object Native+RECT
    [void][Native]::GetWindowRect($hwnd, [ref]$r)
    $pt = New-Object Native+POINT
    $pt.X = [int](($r.Left + $r.Right) / 2)
    $pt.Y = [int](($r.Top + $r.Bottom) / 2)
    $h = [Native]::WindowFromPoint($pt)
    $root = [Native]::GetAncestor($h, 2)
    $rootW = [Native]::GetAncestor($hwnd, 2)
    return ($root -eq $rootW) -or ($h -eq $hwnd)
  } catch { return $false }
}

function Test-ProcessElevated([int]$procId) {
  # $true/$false, or $null when unknown (e.g. access denied)
  $h = [Native]::OpenProcess(0x1000, $false, $procId)   # PROCESS_QUERY_LIMITED_INFORMATION
  if ($h -eq [IntPtr]::Zero) { return $null }
  $tok = [IntPtr]::Zero
  $buf = [IntPtr]::Zero
  try {
    if (-not [Native]::OpenProcessToken($h, 0x0008, [ref]$tok)) { return $null }   # TOKEN_QUERY
    $buf = [System.Runtime.InteropServices.Marshal]::AllocHGlobal(4)
    $len = 0
    if (-not [Native]::GetTokenInformation($tok, 20, $buf, 4, [ref]$len)) { return $null }   # TokenElevation
    return ([System.Runtime.InteropServices.Marshal]::ReadInt32($buf) -ne 0)
  } catch {
    return $null
  } finally {
    if ($buf -ne [IntPtr]::Zero) { [System.Runtime.InteropServices.Marshal]::FreeHGlobal($buf) }
    if ($tok -ne [IntPtr]::Zero) { [void][Native]::CloseHandle($tok) }
    [void][Native]::CloseHandle($h)
  }
}

function Save-Screenshot($req) {
  $target = "screen"
  if ($req.target) { $target = [string]$req.target }
  $path = $null
  $bounds = $null
  $w = 0
  $h = 0
  $originX = 0
  $originY = 0
  $bmp = $null

  if ($target -eq "window") {
    $resolved = Resolve-Window $req.window
    if (-not $resolved.ok) { return $resolved }
    $win = $resolved.window
    $hwnd = [IntPtr][int64]$win.id
    $rect = New-Object Native+RECT
    [void][Native]::GetWindowRect($hwnd, [ref]$rect)
    $w = $rect.Right - $rect.Left
    $h = $rect.Bottom - $rect.Top
    if ($w -le 0 -or $h -le 0) { return @{ ok = $false; error = "window has no visible area (minimized?)" } }
    $originX = $rect.Left
    $originY = $rect.Top
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $hdc = $g.GetHdc()
    $printed = [Native]::PrintWindow($hwnd, $hdc, 2)
    $g.ReleaseHdc($hdc)
    if (-not $printed) {
      $g.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size($w, $h)))
      $capture = "screen"
    } elseif (-not (Test-BitmapDetail $bmp)) {
      # WinUI/UWP windows render blank (or title-bar only) through PrintWindow ->
      # grab the real pixels from the screen. If the window is occluded the capture
      # shows whatever is on top; the caller gets occluded=true to notice that.
      $onTop = Test-WindowOnTop $hwnd
      $g.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size($w, $h)))
      $capture = "screen"
      $occluded = (-not $onTop)
    }
    $bounds = @{ x = $rect.Left; y = $rect.Top; w = $w; h = $h }
  }
  elseif ($target -eq "monitor") {
    $index = 0
    if ($req.monitor -ne $null) { $index = [int]$req.monitor }
    if ($index -lt 0 -or $index -ge $script:Screens.Count) { return @{ ok = $false; error = "monitor index out of range (0..$($script:Screens.Count - 1))" } }
    $b = $script:Screens[$index].Bounds
    $w = $b.Width; $h = $b.Height
    $originX = $b.X; $originY = $b.Y
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($b.X, $b.Y, 0, 0, (New-Object System.Drawing.Size($w, $h)))
    $bounds = @{ x = $b.X; y = $b.Y; w = $w; h = $h }
  }
  else {
    $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $w = $vs.Width; $h = $vs.Height
    $originX = $vs.X; $originY = $vs.Y
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($vs.X, $vs.Y, 0, 0, (New-Object System.Drawing.Size($w, $h)))
    $bounds = @{ x = $vs.X; y = $vs.Y; w = $w; h = $h }
  }

  if ($req.cursor) {
    try {
      $pos = [System.Windows.Forms.Cursor]::Position
      $cur = [System.Windows.Forms.Cursor]::Current
      $cx = $pos.X - $originX
      $cy = $pos.Y - $originY
      $g.DrawIcon([System.Drawing.Icon]::FromHandle($cur.Handle), (New-Object System.Drawing.Rectangle($cx, $cy, 32, 32)))
    } catch {}
  }

  $dir = Join-Path $env:TEMP "sircode\computer-use"
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  # Optional downscale (token savings): $req.scale in (0,1]
  $scale = 1.0
  if ($req.scale) {
    try { $scale = [double]$req.scale } catch { $scale = 1.0 }
  }
  if ($scale -gt 0 -and $scale -lt 1) {
    $nw = [Math]::Max(1, [int][Math]::Round($w * $scale))
    $nh = [Math]::Max(1, [int][Math]::Round($h * $scale))
    $small = New-Object System.Drawing.Bitmap($nw, $nh)
    $gs = [System.Drawing.Graphics]::FromImage($small)
    $gs.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $gs.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $gs.DrawImage($bmp, 0, 0, $nw, $nh)
    $gs.Dispose()
    $bmp.Dispose()
    $bmp = $small
    $w = $nw
    $h = $nh
  } else {
    $scale = 1.0
  }
  $file = Join-Path $dir ("shot-" + (Get-Date -Format "yyyyMMdd-HHmmss-fff") + ".png")
  $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose()
  $bmp.Dispose()

  return @{
    path = $file
    target = $target
    capture = $(if ($capture) { $capture } else { "print" })
    occluded = $(if ($occluded) { $true } else { $false })
    scale = $scale
    width = $w
    height = $h
    bounds = $bounds
    monitors = $script:Screens.Count
  }
}

$out = $null
try {
  $raw = [Console]::In.ReadToEnd()
  if ([string]::IsNullOrWhiteSpace($raw)) { throw "no input" }
  $req = $raw | ConvertFrom-Json
  $command = [string]$req.command
  switch ($command) {
    "list" {
      $req | Add-Member -NotePropertyName action -NotePropertyValue "list" -Force
      $data = Invoke-WindowAction $req
    }
    "apps" { $data = @{ apps = @(Get-Apps) } }
    "launch" { $data = Start-App $req.app }
    "window" { $data = Invoke-WindowAction $req }
    "resolve" {
      $r = Resolve-Window $req.window
      if ($r.ok) {
        $data = @{ id = $r.window.id; title = $r.window.title; process = $r.window.process; pid = $r.window.pid; x = $r.window.x; y = $r.window.y; w = $r.window.w; h = $r.window.h }
      } else {
        $data = @{ ok = $false; error = $r.error; candidates = $r.candidates }
      }
    }
    "screenshot" { $data = Save-Screenshot $req }
    "integrity" {
      $resolved = Resolve-Window $req.window
      if (-not $resolved.ok) { $data = $resolved } else {
        $win = $resolved.window
        $elev = Test-ProcessElevated ([int]$win.pid)
        $selfElev = Test-ProcessElevated $PID
        $data = @{
          id = $win.id
          window = $win.title
          pid = $win.pid
          elevated = $elev
          self_elevated = $selfElev
          can_control = -not (($elev -eq $true) -and ($selfElev -ne $true))
          on_top = (Test-WindowOnTop ([IntPtr][int64]$win.id))
        }
      }
    }
    "clipboard_set" {
      Set-Clipboard -Value ([string]$req.text)
      $data = @{ result = "clipboard set"; chars = ([string]$req.text).Length }
    }
    "clipboard_get" {
      $data = @{ result = "ok"; text = (Get-Clipboard -Raw) }
    }
    "keyboard" { $data = Invoke-Keyboard $req }
    default { throw "unknown command '$command'" }
  }
  if ($data -ne $null -and $data.ContainsKey("ok") -and -not $data.ok) {
    $out = @{ ok = $false; error = $data.error; candidates = $data.candidates } | ConvertTo-Json -Depth 10 -Compress
  } else {
    $out = @{ ok = $true; data = $data } | ConvertTo-Json -Depth 10 -Compress
  }
} catch {
  $out = @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
}
[Console]::Out.Write($out)
