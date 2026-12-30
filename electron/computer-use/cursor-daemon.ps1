param([int]$Port = 57331)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$code = @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

public static class CN {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; public POINT(int x, int y) { X = x; Y = y; } }
  [StructLayout(LayoutKind.Sequential, Pack = 1)] public struct BLENDFUNCTION { public byte BlendOp; public byte BlendFlags; public byte SourceConstantAlpha; public byte AlphaFormat; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public HARDWAREINPUT hi; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }

  [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
  [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr hdc);
  [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr hdc);
  [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr hdc, IntPtr obj);
  [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr obj);
  [DllImport("user32.dll", SetLastError = true)] public static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref POINT pptDst, ref Size psize, IntPtr hdcSrc, ref POINT pptSrc, int crKey, ref BLENDFUNCTION pblend, int dwFlags);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hWnd, ref POINT p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "PostMessageW")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll", SetLastError = true)] public static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short VkKeyScanW(char ch);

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
  public static void KeyDown(ushort vk) { SendKey(vk, 0, 0x0000); }
  public static void KeyUp(ushort vk) { SendKey(vk, 0, 0x0002); }

  public static void MouseInput(uint flags, int dx, int dy, uint data) {
    INPUT input = new INPUT();
    input.type = 0;
    input.u.mi.dx = dx;
    input.u.mi.dy = dy;
    input.u.mi.mouseData = data;
    input.u.mi.dwFlags = flags;
    SendInput(1, new INPUT[] { input }, Marshal.SizeOf(typeof(INPUT)));
  }
}

public class AgentCursor : Form {
  const int WS_EX_LAYERED = 0x80000, WS_EX_TRANSPARENT = 0x20, WS_EX_NOACTIVATE = 0x8000000, WS_EX_TOOLWINDOW = 0x80;
  const int SW_HIDE = 0, SW_SHOWNOACTIVATE = 4;
  const int SPRITE = 80, TIPX = 6, TIPY = 6;
  const int IDLE_MS = 10000;  // start fading out after 10 s without use
  const int FADE_MS = 1300;   // fade in/out duration (1-1.5 s)
  const int RIPPLE_GROW_MS = 320, RIPPLE_FADE_MS = 220;
  const float RIPPLE_START_DIAMETER = 3f;
  // Keep the source-over composite subtle when the glow layers overlap.
  const float RIPPLE_CORE_ALPHA = 0.022f, RIPPLE_OUTER_ALPHA = 0.022f, RIPPLE_MID_ALPHA = 0.019f;
  int RIPPLE_PAD, FRAME_SIZE;

  const uint WM_MOUSEMOVE = 0x0200, WM_LBUTTONDOWN = 0x0201, WM_LBUTTONUP = 0x0202, WM_LBUTTONDBLCLK = 0x0203;
  const uint WM_RBUTTONDOWN = 0x0204, WM_RBUTTONUP = 0x0205, WM_RBUTTONDBLCLK = 0x0206;
  const uint WM_MBUTTONDOWN = 0x0207, WM_MBUTTONUP = 0x0208, WM_MBUTTONDBLCLK = 0x0209;
  const uint WM_XBUTTONDOWN = 0x020B, WM_XBUTTONUP = 0x020C, WM_XBUTTONDBLCLK = 0x020D, WM_MOUSEWHEEL = 0x020A;
  const uint WM_KEYDOWN = 0x0100, WM_KEYUP = 0x0101, WM_CHAR = 0x0102;
  const uint MK_LBUTTON = 0x0001, MK_RBUTTON = 0x0002, MK_MBUTTON = 0x0010, MK_XBUTTON1 = 0x0020, MK_XBUTTON2 = 0x0040;

  const uint MOUSEEVENTF_MOVE = 0x0001, MOUSEEVENTF_LEFTDOWN = 0x0002, MOUSEEVENTF_LEFTUP = 0x0004;
  const uint MOUSEEVENTF_RIGHTDOWN = 0x0008, MOUSEEVENTF_RIGHTUP = 0x0010;
  const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020, MOUSEEVENTF_MIDDLEUP = 0x0040;
  const uint MOUSEEVENTF_XDOWN = 0x0080, MOUSEEVENTF_XUP = 0x0100, MOUSEEVENTF_WHEEL = 0x0800;
  const uint MOUSEEVENTF_ABSOLUTE = 0x8000, MOUSEEVENTF_VIRTUALDESK = 0x4000;

  Bitmap sprite;
  float x = 400, y = 300;
  bool visible = false, busy = false;
  bool rippleActive = false, rippleHeld = false, rippleDirty = false;
  string rippleButton = "";
  long rippleStartedAt = 0, rippleReleasedAt = -1;
  float rippleDiameter = 0, rippleOpacity = 0, rippleMaxDiameter = 0;
  double alpha = 0;              // 0..255 layered window opacity
  double lastUse = Environment.TickCount;
  double lastTick = 0;
  double lastDt = 16;
  // Glow border ("agent is controlling the computer")
  const string BORDER_CAPTION = "Komputerem steruje Sir Code";
  const int BORDER_IDLE_MS = 4000;
  const int BORDER_FADE_MS = 700;
  List<GlowBorder> borders = new List<GlowBorder>();
  bool borderEnabled = true;
  bool realHeld = false;   // a real (SendInput) button is currently held down (manual down/move/up drag)
  int topTick = 0;         // re-assert topmost counter
  double borderAlpha = 0, borderLastPushed = -1, borderLastUse = 0;
  int borderTick = 0;
  string cuMode = "normal";   // "normal" = no mouse/keyboard; "computer" = full control + indicator

  static string ModeFile() {
    string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Temp", "sircode", "computer-use");
    Directory.CreateDirectory(dir);
    return Path.Combine(dir, "mode.txt");
  }

  void SetMode(string m) {
    cuMode = m;
    try { File.WriteAllText(ModeFile(), m); } catch { }
  }

  void LoadMode() {
    try {
      string m = File.ReadAllText(ModeFile()).Trim().ToLower();
      if (m == "computer") cuMode = "computer";
      else cuMode = "normal";
    } catch { cuMode = "normal"; }
  }
  System.Windows.Forms.Timer tick;
  TcpListener listener;
  readonly List<NetworkStream> clients = new List<NetworkStream>();
  readonly Dictionary<NetworkStream, StringBuilder> buffers = new Dictionary<NetworkStream, StringBuilder>();

  public AgentCursor(string pluginDir) {
    pluginPath = pluginDir;
    FormBorderStyle = FormBorderStyle.None;
    ShowInTaskbar = false;
    TopMost = true;
    StartPosition = FormStartPosition.Manual;
    BackColor = Color.Black;
    sprite = LoadSprite();
    ResizeFrameForSprite();
    LoadMode();
    tick = new System.Windows.Forms.Timer();
    tick.Interval = 40;
    tick.Tick += (s, e) => Pump();
    tick.Start();
  }

  string pluginPath = "";

  /** Prefer cursor.png (any designed cursor, tip at its top-left corner); fall back to the drawn sprite. */
  Bitmap LoadSprite() {
    try {
      if (!string.IsNullOrEmpty(pluginPath)) {
        string png = Path.Combine(pluginPath, "cursor.png");
        if (File.Exists(png)) {
          using (var src = new Bitmap(png)) {
            var bmp = new Bitmap(SPRITE, SPRITE, PixelFormat.Format32bppArgb);
            using (var g = Graphics.FromImage(bmp)) {
              g.InterpolationMode = InterpolationMode.HighQualityBicubic;
              g.PixelOffsetMode = PixelOffsetMode.HighQuality;
              float k = Math.Min(SPRITE / (float)src.Width, SPRITE / (float)src.Height);
              int dw = (int)Math.Round(src.Width * k), dh = (int)Math.Round(src.Height * k);
              g.DrawImage(src, TIPX, TIPY, dw, dh);
            }
            return bmp;
          }
        }
      }
    } catch { }
    return MakeSprite();
  }

  Rectangle MeasureVisibleBounds(Bitmap image) {
    int left = image.Width, top = image.Height, right = -1, bottom = -1;
    for (int py = 0; py < image.Height; py++) {
      for (int px = 0; px < image.Width; px++) {
        if (image.GetPixel(px, py).A < 8) continue;
        left = Math.Min(left, px); top = Math.Min(top, py);
        right = Math.Max(right, px); bottom = Math.Max(bottom, py);
      }
    }
    return right < left ? new Rectangle(0, 0, image.Width, image.Height) :
      Rectangle.FromLTRB(left, top, right + 1, bottom + 1);
  }

  void ResizeFrameForSprite() {
    Rectangle bounds = MeasureVisibleBounds(sprite);
    rippleMaxDiameter = Math.Max(bounds.Width, bounds.Height);
    RIPPLE_PAD = (int)Math.Ceiling(rippleMaxDiameter * 0.9f) + 4;
    FRAME_SIZE = SPRITE + 2 * RIPPLE_PAD;
    Size = new Size(FRAME_SIZE, FRAME_SIZE);
  }

  protected override CreateParams CreateParams {
    get {
      var cp = base.CreateParams;
      cp.ExStyle |= WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
      return cp;
    }
  }
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override void OnPaintBackground(PaintEventArgs e) { }

  /** Polygon with rounded corners as one closed contour (bezier corners). */
  static GraphicsPath RoundedPolygon(PointF[] pts, float radius) {
    int n = pts.Length;
    var p1s = new PointF[n];
    var p2s = new PointF[n];
    for (int i = 0; i < n; i++) {
      PointF prev = pts[(i - 1 + n) % n], cur = pts[i], next = pts[(i + 1) % n];
      float v1x = prev.X - cur.X, v1y = prev.Y - cur.Y;
      float v2x = next.X - cur.X, v2y = next.Y - cur.Y;
      float l1 = (float)Math.Sqrt(v1x * v1x + v1y * v1y) + 0.0001f;
      float l2 = (float)Math.Sqrt(v2x * v2x + v2y * v2y) + 0.0001f;
      float r = Math.Min(radius, Math.Min(l1, l2) / 2.2f);
      p1s[i] = new PointF(cur.X + v1x / l1 * r, cur.Y + v1y / l1 * r);
      p2s[i] = new PointF(cur.X + v2x / l2 * r, cur.Y + v2y / l2 * r);
    }
    var path = new GraphicsPath();
    path.StartFigure();
    for (int i = 0; i < n; i++) {
      int next = (i + 1) % n;
      path.AddLine(p2s[i], p1s[next]);
      path.AddBezier(p1s[next], pts[next], pts[next], p2s[next]);
    }
    path.CloseFigure();
    return path;
  }

  static Bitmap MakeSprite(float scale = 1f) {
    int size = Math.Max(8, (int)Math.Round(80 * scale));
    var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
    using (var g = Graphics.FromImage(bmp)) {
      g.SmoothingMode = SmoothingMode.AntiAlias;
      g.PixelOffsetMode = PixelOffsetMode.HighQuality;
      g.InterpolationMode = InterpolationMode.HighQualityBicubic;
      if (scale != 1f) g.ScaleTransform(scale, scale);

      // Classic chunky pointer silhouette (macOS-like), tip at (6,6).
      PointF[] pts = {
        new PointF(6, 6), new PointF(6, 62), new PointF(21, 47), new PointF(31, 69),
        new PointF(45, 63), new PointF(34, 41), new PointF(56, 41)
      };
      var shape = RoundedPolygon(pts, 3.8f);

      // Drop shadow (two passes).
      using (var soft = new SolidBrush(Color.FromArgb(34, 0, 0, 0))) {
        var sh = (GraphicsPath)shape.Clone();
        using (var m = new Matrix()) { m.Translate(6, 7); sh.Transform(m); }
        g.FillPath(soft, sh);
      }
      using (var hard = new SolidBrush(Color.FromArgb(66, 0, 0, 0))) {
        var sh = (GraphicsPath)shape.Clone();
        using (var m = new Matrix()) { m.Translate(3f, 3.5f); sh.Transform(m); }
        g.FillPath(hard, sh);
      }

      // Deep black body with a hint of graphite for depth.
      using (var body = new LinearGradientBrush(new Point(8, 8), new Point(50, 62), Color.FromArgb(255, 44, 46, 54), Color.FromArgb(255, 2, 2, 3))) {
        g.FillPath(body, shape);
      }

      // Gentle glassy sheen along the upper-left edge.
      using (var gloss = new LinearGradientBrush(new Point(6, 6), new Point(30, 48), Color.FromArgb(64, 210, 220, 240), Color.FromArgb(0, 210, 220, 240))) {
        g.FillPath(gloss, shape);
      }

      // Small specular highlight near the tip.
      using (var spec = new SolidBrush(Color.FromArgb(120, 240, 245, 255))) {
        g.FillEllipse(spec, 10.5f, 13f, 3.4f, 9f);
      }
    }
    return bmp;
  }

  public void StartServer(int port) {
    listener = new TcpListener(IPAddress.Loopback, port);
    listener.ExclusiveAddressUse = true;   // only one daemon may own the port
    listener.Start();
  }

  void FillRippleEllipse(Graphics g, float cx, float cy, float diameter,
                         float opacity, float layerAlpha, Color color) {
    int a = (int)Math.Round(255f * Math.Max(0f,
        Math.Min(1f, opacity * layerAlpha)));
    using (var brush = new SolidBrush(Color.FromArgb(a, color.R, color.G, color.B)))
      g.FillEllipse(brush, cx - diameter / 2f, cy - diameter / 2f,
                    diameter, diameter);
  }

  void DrawRipple(Graphics g, float cx, float cy, float diameter, float opacity) {
    FillRippleEllipse(g, cx, cy, diameter * 1.8f, opacity, RIPPLE_OUTER_ALPHA,
                      Color.FromArgb(67, 164, 255));
    FillRippleEllipse(g, cx, cy, diameter * 1.35f, opacity, RIPPLE_MID_ALPHA,
                      Color.FromArgb(57, 146, 255));
    FillRippleEllipse(g, cx, cy, diameter, opacity, RIPPLE_CORE_ALPHA,
                      Color.FromArgb(90, 180, 255));
  }

  void Render() {
    UpdateRipple();
    try {
      using (var frame = new Bitmap(FRAME_SIZE, FRAME_SIZE, PixelFormat.Format32bppArgb))
      using (var g = Graphics.FromImage(frame)) {
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
        g.Clear(Color.Transparent);
        if (rippleActive)
          DrawRipple(g, TIPX + RIPPLE_PAD, TIPY + RIPPLE_PAD,
                     rippleDiameter, rippleOpacity);
        g.DrawImage(sprite, RIPPLE_PAD, RIPPLE_PAD, SPRITE, SPRITE);

        var dst = new CN.POINT((int)Math.Round(x) - TIPX - RIPPLE_PAD,
                               (int)Math.Round(y) - TIPY - RIPPLE_PAD);
        var size = new Size(FRAME_SIZE, FRAME_SIZE);
        var src = new CN.POINT(0, 0);
        var blend = new CN.BLENDFUNCTION();
        blend.BlendOp = 0;
        blend.SourceConstantAlpha = (byte)Math.Max(0, Math.Min(255, Math.Round(alpha)));
        blend.AlphaFormat = 1;

        IntPtr screenDc = IntPtr.Zero, memDc = IntPtr.Zero;
        IntPtr hBitmap = IntPtr.Zero, oldBitmap = IntPtr.Zero;
        try {
          screenDc = CN.GetDC(IntPtr.Zero);
          memDc = CN.CreateCompatibleDC(screenDc);
          hBitmap = frame.GetHbitmap(Color.FromArgb(0));
          oldBitmap = CN.SelectObject(memDc, hBitmap);
          CN.UpdateLayeredWindow(Handle, screenDc, ref dst, ref size, memDc,
                                 ref src, 0, ref blend, 2);
        } finally {
          if (oldBitmap != IntPtr.Zero && memDc != IntPtr.Zero)
            CN.SelectObject(memDc, oldBitmap);
          if (hBitmap != IntPtr.Zero) CN.DeleteObject(hBitmap);
          if (memDc != IntPtr.Zero) CN.DeleteDC(memDc);
          if (screenDc != IntPtr.Zero) CN.ReleaseDC(IntPtr.Zero, screenDc);
        }
      }
    } catch {
      // Rendering is best-effort; never make input depend on the visual effect.
    }
  }

  void BeginRipple(string button) {
    rippleButton = (button ?? "left").ToLowerInvariant();
    rippleStartedAt = Stopwatch.GetTimestamp();
    rippleReleasedAt = -1;
    rippleDiameter = RIPPLE_START_DIAMETER;
    rippleOpacity = 1f;
    rippleHeld = true;
    rippleActive = true;
    rippleDirty = true;
  }

  void ReleaseRipple(string button) {
    if (!rippleActive || !rippleHeld ||
        !String.Equals(button, rippleButton, StringComparison.OrdinalIgnoreCase)) return;
    rippleHeld = false;
    rippleReleasedAt = Stopwatch.GetTimestamp();
    rippleDirty = true;
  }

  bool UpdateRipple() {
    if (!rippleActive) return false;
    bool changed = rippleDirty;
    rippleDirty = false;
    long now = Stopwatch.GetTimestamp();
    double elapsedMs = Math.Max(0.0,
        (now - rippleStartedAt) * 1000.0 / Stopwatch.Frequency);
    float t = (float)Math.Max(0.0, Math.Min(1.0, elapsedMs / RIPPLE_GROW_MS));
    float eased = 1f - (1f - t) * (1f - t);
    float nextDiameter = RIPPLE_START_DIAMETER +
        (rippleMaxDiameter - RIPPLE_START_DIAMETER) * eased;
    double releaseMs = rippleReleasedAt < 0 ? double.PositiveInfinity :
        Math.Max(0.0, (rippleReleasedAt - rippleStartedAt) * 1000.0 / Stopwatch.Frequency);
    double fadeAtMs = Math.Max(releaseMs, RIPPLE_GROW_MS);
    float nextOpacity = rippleReleasedAt < 0 || elapsedMs < fadeAtMs ? 1f :
        (float)Math.Max(0.0, 1.0 - (elapsedMs - fadeAtMs) / RIPPLE_FADE_MS);
    bool finished = rippleReleasedAt >= 0 && elapsedMs >= fadeAtMs + RIPPLE_FADE_MS;
    if (finished) nextOpacity = 0f;
    changed = changed || Math.Abs(nextDiameter - rippleDiameter) >= 0.25f ||
        Math.Abs(nextOpacity - rippleOpacity) >= 0.01f || finished;
    rippleDiameter = nextDiameter;
    rippleOpacity = nextOpacity;
    if (finished) { rippleActive = false; rippleHeld = false; rippleButton = ""; }
    return changed;
  }

  /** Mark cursor activity (resets the idle timer and shows the glow border). */
  void Touch() {
    lastUse = Environment.TickCount;
    borderLastUse = lastUse;
    AssertTop();
  }

  /**
   * Appear BEFORE moving/acting: when the overlay is not (nearly) visible, fade it
   * in at its CURRENT position first (1-1.5 s) — so a move is never an instant pop+snap.
   */
  void EnsureVisible() {
    Touch();
    if (alpha >= 240) return;
    var sw = Stopwatch.StartNew();
    while (alpha < 240 && sw.ElapsedMilliseconds < FADE_MS + 500) {
      UpdateFade();
      Application.DoEvents();
      Thread.Sleep(10);
    }
  }

  /**
   * Keep the overlay above everything: an app the agent raised (topmost_on) would
   * otherwise sit in the same topmost band and cover the cursor.
   */
  void AssertTop() {
    try { CN.SetWindowPos(Handle, (IntPtr)(-1), 0, 0, 0, 0, 0x0002 | 0x0001 | 0x0010); } catch { }   // HWND_TOPMOST, SWP_NOMOVE|NOSIZE|NOACTIVATE
  }

  /** Create/show one glow border window per monitor (called once at startup). */
  public void ShowBorder() {
    if (!borderEnabled) return;
    BuildBorders();
  }

  void BuildBorders() {
    foreach (var b in borders) { try { b.Close(); b.Dispose(); } catch { } }
    borders.Clear();
    foreach (var s in Screen.AllScreens) {
      var b = new GlowBorder(BORDER_CAPTION, s.Bounds);
      b.Show();
      b.SetAlpha(0);
      borders.Add(b);
    }
    borderLastPushed = -1;
  }

  /** True when the monitor layout changed (plug/unplug/resolution). */
  bool MonitorsChanged() {
    var now = Screen.AllScreens;
    if (now.Length != borders.Count) return true;
    for (int i = 0; i < now.Length; i++) if (now[i].Bounds != borders[i].Monitor) return true;
    return false;
  }

  void ShowNow() {
    Touch();
    alpha = 255;
    visible = true;
    Render();
  }

  void HideNow() {
    alpha = 0;
    visible = false;
    Render();
  }

  /** Smooth fade: out after IDLE_MS of no use, back in on the next activity. */
  void UpdateFade() {
    double now = Environment.TickCount;
    if (lastTick == 0) lastTick = now;
    double dt = now - lastTick;
    lastTick = now;
    if (dt <= 0 || dt > 500) dt = 16;
    lastDt = dt;
    if (cuMode == "computer") {
      // In computer-use mode the cursor stays fully visible all the time,
      // just like the blue border frame.
      if (alpha < 255) {
        alpha = 255;
        visible = true;
        Render();
      }
      return;
    }
    // Normal mode: original idle fade behaviour.
    bool active = (now - lastUse) < IDLE_MS;
    if (visible && alpha < 0.5) visible = false;
    bool wantVisible = active || alpha > 0.5;
    if (!wantVisible) return;
    double target = active ? 255 : 0;
    if (Math.Abs(alpha - target) < 0.4) return;
    double step = 255.0 * dt / FADE_MS;
    alpha = target > alpha ? Math.Min(target, alpha + step) : Math.Max(target, alpha - step);
    visible = alpha > 0.5;
    Render();
  }

  /** Glow borders: shown the whole time computer-use mode is on (breathing), hidden otherwise. */
  void UpdateBorder() {
    if (borders.Count == 0) return;
    // Auto-heal when monitors are plugged/unplugged or change resolution.
    borderTick++;
    if (borderTick % 50 == 0 && MonitorsChanged()) {
      BuildBorders();
    } else if (borderTick % 75 == 0) {
      // Keep the frame readable as windows and wallpapers change underneath it.
      foreach (var b in borders) b.RefreshTheme();
    }
    // Re-assert topmost now and then (a topmost app the agent raised can cover the frame).
    if (borderTick % 50 == 0 && borderAlpha > 5) {
      foreach (var b in borders) b.AssertTop();
    }
    if (!borderEnabled) {
      if (borderAlpha > 0.5 || borderLastPushed != 0) {
        borderAlpha = 0;
        foreach (var b in borders) b.SetAlpha(0);
        borderLastPushed = 0;
      }
      return;
    }
    double now = Environment.TickCount;
    double target = cuMode == "computer" ? (208 + 42 * Math.Sin(now / 420.0)) : 0;
    double step = 255.0 * Math.Max(8, Math.Min(120, lastDt)) / BORDER_FADE_MS;
    if (target > borderAlpha) borderAlpha = Math.Min(target, borderAlpha + step);
    else if (target < borderAlpha) borderAlpha = Math.Max(target, borderAlpha - step);
    if (Math.Abs(borderAlpha - borderLastPushed) >= 2) {
      byte a = (byte)Math.Max(0, Math.Min(255, Math.Round(borderAlpha)));
      foreach (var b in borders) b.SetAlpha(a);
      borderLastPushed = borderAlpha;
    }
  }

  bool IsComputerMode() { return cuMode == "computer"; }

  string ModeError() {
    return "err BRAK UPRAWNIEN: tryb 'computer use' jest WYLACZONY. Wlacz go komputerowo (computer_use_mode { action: \"on\" }), aby uzywac myszki/klawiatury; na ekranie pojawi sie wtedy informacja, ze agent uzywa komputera.";
  }

  string ModeErrorJson() {
    return Json(false, error: "BRAK UPRAWNIEN: tryb 'computer use' jest WYLACZONY. Wlacz go przez computer_use_mode { action: \"on\" }, aby uzywac myszki/klawiatury.");
  }

  void Pump() {
    if (busy) return;
    busy = true;
    try {
      if (UpdateRipple()) Render();
      UpdateFade();
      UpdateBorder();
      // Re-assert topmost now and then while visible (other topmost windows may cover us).
      if (++topTick % 25 == 0) {
        if (alpha > 5) AssertTop();
      }
      while (listener != null && listener.Pending()) {
        var client = listener.AcceptTcpClient();
        var stream = client.GetStream();
        clients.Add(stream);
        buffers[stream] = new StringBuilder();
      }
      for (int i = clients.Count - 1; i >= 0; i--) {
        var stream = clients[i];
        if (!stream.DataAvailable) continue;
        var buf = buffers[stream];
        var bytes = new byte[4096];
        int read = stream.Read(bytes, 0, bytes.Length);
        if (read <= 0) {
          clients.RemoveAt(i);
          buffers.Remove(stream);
          try { stream.Close(); } catch { }
          continue;
        }
        buf.Append(Encoding.UTF8.GetString(bytes, 0, read));
        string all = buf.ToString();
        int nl;
        while ((nl = all.IndexOf('\n')) >= 0) {
          string line = all.Substring(0, nl).Trim();
          all = all.Substring(nl + 1);
          if (line.Length > 0) {
            string response = Execute(line);
            var outBytes = Encoding.UTF8.GetBytes(response + "\n");
            try { stream.Write(outBytes, 0, outBytes.Length); } catch { }
          }
        }
        buf.Clear();
        buf.Append(all);
      }
    } catch { } finally { busy = false; }
  }

  string Execute(string line) {
    try {
      var parts = line.Split(' ');
      IntPtr targetWin = IntPtr.Zero;
      bool focusFirst = false;
      string button = "left";
      string cmd = parts[0].ToLower();

      // Gate: anything that simulates input requires computer-use mode.
      string[] inputCmds = { "move", "jump", "click", "double", "right", "middle", "down", "up", "drag", "draw", "scroll", "ui-act", "ui-drag", "ui-hover" };
      if (Array.IndexOf(inputCmds, cmd) >= 0 && !IsComputerMode()) {
        return cmd.StartsWith("ui-") ? ModeErrorJson() : ModeError();
      }

      switch (cmd) {
        case "status": return string.Format("ok x={0} y={1} visible={2} alpha={3} idle={4} border={5} mode={6} idle_ms={7} fade_ms={8}", (int)x, (int)y, visible ? 1 : 0, (int)Math.Round(alpha), (int)(Environment.TickCount - lastUse), (int)Math.Round(borderAlpha), cuMode, IDLE_MS, FADE_MS);
        case "mode": {
          if (parts.Length > 1) {
            string m = parts[1].ToLower();
            if (m == "on" || m == "computer") SetMode("computer");
            else if (m == "off" || m == "normal") SetMode("normal");
            else return "err nieznany tryb '" + parts[1] + "' (uzyj: normal|computer)";
          }
          return "ok mode=" + cuMode;
        }
        case "show": ShowNow(); return "ok";
        case "hide": HideNow(); return "ok";
        case "jump": {
          x = int.Parse(parts[1]); y = int.Parse(parts[2]);
          EnsureVisible();
          Render();
          return "ok";
        }
        case "move": {
          int tx = int.Parse(parts[1]), ty = int.Parse(parts[2]);
          int dur = parts.Length > 3 ? int.Parse(parts[3]) : 0;
          bool real = realHeld;
          for (int i = 3; i < parts.Length; i++) if (parts[i] == "mode" && i + 1 < parts.Length) real = parts[++i].ToLower() == "real";
          Glide(tx, ty, dur);
          if (real) RealMoveTo(tx, ty);
          return "ok";
        }
        case "click":
        case "double":
        case "right":
        case "middle": {
          string name = parts[0].ToLower();
          button = name == "right" ? "right" : name == "middle" ? "middle" : "left";
          int tx = -1, ty = -1, dur = 0;
          string mode = "messages";
          bool restore = true;
          for (int i = 1; i < parts.Length; i++) {
            if (parts[i] == "at" && i + 2 < parts.Length) { tx = int.Parse(parts[i + 1]); ty = int.Parse(parts[i + 2]); i += 2; }
            else if (parts[i] == "mode") { mode = parts[++i]; }
            else if (parts[i] == "button") { button = parts[++i].ToLower(); }
            else if (parts[i] == "win") { targetWin = (IntPtr)long.Parse(parts[++i]); }
            else if (parts[i] == "focus") { focusFirst = true; }
            else if (parts[i] == "dur") { dur = int.Parse(parts[++i]); }
            else if (parts[i] == "norestore") { restore = false; }
          }
          EnsureVisible();
          if (tx >= 0) Glide(tx, ty, dur);
          bool dbl = name == "double";
          if (mode == "real") {
            IntPtr win = targetWin != IntPtr.Zero ? targetWin : PointHandle((int)x, (int)y, IntPtr.Zero);
            if (focusFirst) FocusWindow(win);
            RealClick(button, dbl, restore);
          } else {
            PostClick(button, dbl, targetWin);
          }
          return "ok";
        }
        case "down":
        case "up": {
          string dmode = "messages";
          for (int i = 1; i < parts.Length; i++) {
            if (parts[i] == "win") { targetWin = (IntPtr)long.Parse(parts[++i]); }
            else if (parts[i] == "focus") { focusFirst = true; }
            else if (parts[i] == "mode") { dmode = parts[++i].ToLower(); }
            else if (IsButton(parts[i])) { button = parts[i].ToLower(); }
          }
          if (focusFirst) FocusWindow(targetWin != IntPtr.Zero ? targetWin : PointHandle((int)x, (int)y, IntPtr.Zero));
          EnsureVisible();
          if (dmode == "real") {
            uint d, u, xd;
            ButtonFlags(button, out d, out u, out xd);
            CN.SetCursorPos((int)x, (int)y);
            Thread.Sleep(50);
            if (parts[0] == "down") SendRealButtonDown(button, d, xd);
            else SendRealButtonUp(button, u, xd);
            realHeld = parts[0] == "down";
          } else {
            PostButton(parts[0] == "down", button, targetWin);
          }
          return "ok";
        }
        case "drag": {
          int x1 = int.Parse(parts[1]), y1 = int.Parse(parts[2]), x2 = int.Parse(parts[3]), y2 = int.Parse(parts[4]);
          button = parts.Length > 5 && IsButton(parts[5]) ? parts[5].ToLower() : "left";
          int dur = 0;
          int di = parts.Length > 5 && IsButton(parts[5]) ? 6 : 5;
          if (parts.Length > di) int.TryParse(parts[di], out dur);
          string dmode = "real";   // posted WM_MOUSE drags are ignored by modern apps (WinUI/WM_POINTER)
          bool restore = true;
          for (int i = 5; i < parts.Length; i++) {
            if (parts[i] == "win") { targetWin = (IntPtr)long.Parse(parts[++i]); }
            else if (parts[i] == "focus") { focusFirst = true; }
            else if (parts[i] == "mode") { dmode = parts[++i].ToLower(); }
            else if (parts[i] == "norestore") { restore = false; }
          }
          EnsureVisible();
          if (dmode == "real") {
            if (targetWin != IntPtr.Zero) FocusWindow(targetWin);   // real input lands on whatever is on top
            RealDrag(x1, y1, x2, y2, button, dur, restore);
          } else {
            Glide(x1, y1, dur);
            if (focusFirst) FocusWindow(targetWin != IntPtr.Zero ? targetWin : PointHandle(x1, y1, IntPtr.Zero));
            PostButton(true, button, targetWin);
            DragTo(x2, y2, button, dur, targetWin);
            PostButton(false, button, targetWin);
          }
          return "ok";
        }
        case "draw": {
          if (parts.Length < 5) return "err draw needs an even list of x y pairs";
          var pts = new List<PointF>();
          int i2 = 1;
          for (; i2 + 1 < parts.Length; i2 += 2) {
            int px, py;
            if (!int.TryParse(parts[i2], out px) || !int.TryParse(parts[i2 + 1], out py)) break;
            pts.Add(new PointF(px, py));
          }
          if (pts.Count < 2) return "err draw needs an even list of x y pairs";
          button = "left";
          string dmode = "real";   // same reason as drag: modern apps ignore posted mouse input
          bool restore = true;
          for (int i = i2; i < parts.Length; i++) {
            if (parts[i] == "win") { targetWin = (IntPtr)long.Parse(parts[++i]); }
            else if (parts[i] == "focus") { focusFirst = true; }
            else if (parts[i] == "mode") { dmode = parts[++i].ToLower(); }
            else if (parts[i] == "norestore") { restore = false; }
          }
          EnsureVisible();
          if (dmode == "real") {
            if (targetWin != IntPtr.Zero) FocusWindow(targetWin);
            RealDraw(pts, 14, restore);
          } else {
            Glide((int)pts[0].X, (int)pts[0].Y, 0);
            if (focusFirst) FocusWindow(targetWin != IntPtr.Zero ? targetWin : PointHandle((int)pts[0].X, (int)pts[0].Y, IntPtr.Zero));
            PostButton(true, button, targetWin);
            for (int i = 1; i < pts.Count; i++) DragTo((int)pts[i].X, (int)pts[i].Y, button, 0, targetWin);
            PostButton(false, button, targetWin);
          }
          return "ok";
        }
        case "scroll": {
          int amount = int.Parse(parts[1]);
          for (int i = 2; i < parts.Length; i++) {
            if (parts[i] == "win") { targetWin = (IntPtr)long.Parse(parts[++i]); }
            else if (parts[i] == "focus") { focusFirst = true; }
          }
          if (focusFirst) FocusWindow(targetWin != IntPtr.Zero ? targetWin : PointHandle((int)x, (int)y, IntPtr.Zero));
          EnsureVisible();
          PostWheel(amount, targetWin);
          return "ok";
        }
        case "seq": {
          string script = parts.Length > 1 ? Encoding.UTF8.GetString(Convert.FromBase64String(parts[1])) : "";
          if (script.Length == 0) return "err seq: brak krokow";
          EnsureVisible();
          return RunSequence(script);
        }
        case "hclick": {
          // hclick x y [button] [dbl] [norestore]
          int hx = int.Parse(parts[1]), hy = int.Parse(parts[2]);
          string hb = parts.Length > 3 && IsButton(parts[3]) ? parts[3].ToLower() : "left";
          bool hdbl = false, hrestore = true;
          for (int i = 3; i < parts.Length; i++) {
            if (parts[i] == "dbl") hdbl = true;
            else if (parts[i] == "norestore") hrestore = false;
          }
          EnsureVisible();
          HumanClick(hx, hy, hb, hdbl, hrestore);
          return "ok human click " + hx + "," + hy;
        }
        case "ui-tree": {
          IntPtr h = parts.Length > 1 && long.Parse(parts[1]) != 0 ? (IntPtr)long.Parse(parts[1]) : IntPtr.Zero;
          int depth = parts.Length > 2 ? int.Parse(parts[2]) : 3;
          int max = parts.Length > 3 ? int.Parse(parts[3]) : 120;
          return UiTree(h, depth, max);
        }
        case "ui-find": {
          IntPtr h = parts.Length > 1 && long.Parse(parts[1]) != 0 ? (IntPtr)long.Parse(parts[1]) : IntPtr.Zero;
          string name = parts.Length > 2 && parts[2] != "-" ? Encoding.UTF8.GetString(Convert.FromBase64String(parts[2])) : "";
          string type = parts.Length > 3 && parts[3] != "-" ? Encoding.UTF8.GetString(Convert.FromBase64String(parts[3])) : "";
          int max = parts.Length > 4 ? int.Parse(parts[4]) : 50;
          return UiFind(h, name, type, max);
        }
        case "ui-act": {
          int refId = int.Parse(parts[1].TrimStart('@', 'u', 'U'));
          string act = parts.Length > 2 ? parts[2] : "read";
          string value = parts.Length > 3 && parts[3] != "-" ? Encoding.UTF8.GetString(Convert.FromBase64String(parts[3])) : "";
          return UiAct(refId, act, value);
        }
        case "ui-hover": {
          int refId = int.Parse(parts[1].TrimStart('@', 'u', 'U'));
          return UiHover(refId);
        }
        case "ui-drag": {
          int fromId = int.Parse(parts[1].TrimStart('@', 'u', 'U'));
          int toId = int.Parse(parts[2].TrimStart('@', 'u', 'U'));
          return UiDrag(fromId, toId);
        }
        case "activity": {
          borderLastUse = Environment.TickCount;
          borderEnabled = true;
          if (parts.Length > 1 && parts[1] != "-" && borders.Count > 0) {
            try {
              string t = Encoding.UTF8.GetString(Convert.FromBase64String(parts[1]));
              foreach (var b in borders) b.SetCaption(t);
            } catch { }
          }
          return "ok";
        }
        case "border": {
          string mode = parts.Length > 1 ? parts[1].ToLower() : "on";
          if (mode == "off") {
            borderEnabled = false;
            borderAlpha = 0;
            borderLastPushed = -1;
            foreach (var b in borders) b.SetAlpha(0);
          } else if (mode == "text" && parts.Length > 2 && borders.Count > 0) {
            try {
              string t = Encoding.UTF8.GetString(Convert.FromBase64String(parts[2]));
              foreach (var b in borders) b.SetCaption(t);
            } catch { }
          } else {
            borderEnabled = true;
            borderLastUse = Environment.TickCount;
          }
          return "ok";
        }
        case "screen": {
          var vs = SystemInformation.VirtualScreen;
          var list = new List<string>();
          foreach (var s in Screen.AllScreens) list.Add(s.Bounds.ToString());
          var infos = new List<string>();
          foreach (var b in borders) infos.Add(b.Info());
          return string.Format("ok virtual={0},{1} {2}x{3} monitors=[{4}] borders=[{5}]", vs.X, vs.Y, vs.Width, vs.Height, string.Join(" | ", list.ToArray()), string.Join(" | ", infos.ToArray()));
        }
        case "border-exclude": {
          if (borders.Count == 0) return "err border not initialised";
          string m = parts.Length > 1 ? parts[1].ToLower() : "on";
          foreach (var b in borders) b.SetCaptureExclusion(m != "off");
          return "ok exclude=" + (borders[0].IsCaptureExcluded() ? "on" : "off");
        }
        case "border-shot": {
          if (borders.Count == 0) return "err border not initialised";
          string bdir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Temp", "sircode", "computer-use");
          Directory.CreateDirectory(bdir);
          var files = new List<string>();
          for (int i = 0; i < borders.Count; i++) {
            string bfile = Path.Combine(bdir, "border-preview-" + i + ".png");
            borders[i].SavePreview(bfile);
            files.Add(bfile);
          }
          return "ok " + string.Join(" | ", files.ToArray());
        }
        case "sprite-shot": {
          string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Temp", "sircode", "computer-use");
          Directory.CreateDirectory(dir);
          string file = Path.Combine(dir, "sprite-preview.png");
          sprite.Save(file, ImageFormat.Png);
          return "ok " + file;
        }
        case "sprite-reload": {
          var old = sprite;
          sprite = LoadSprite();
          ResizeFrameForSprite();
          try { if (old != null) old.Dispose(); } catch { }
          Render();
          return "ok sprite reloaded (" + (File.Exists(Path.Combine(pluginPath, "cursor.png")) ? "cursor.png" : "drawn") + ")";
        }
        case "sprite-export": {
          string target = parts.Length > 1 && parts[1] != "-" ? parts[1] : Path.Combine(pluginPath, "cursor.png");
          using (var big = MakeSprite(4f)) big.Save(target, ImageFormat.Png);
          return "ok " + target;
        }
        case "quit": Application.Exit(); return "ok";
        default: return "err unknown command '" + parts[0] + "'";
      }
    } catch (Exception ex) {
      return "err " + ex.Message;
    }
  }

  bool IsButton(string name) {
    switch (name.ToLower()) {
      case "left": case "right": case "middle": case "x1": case "x2": return true;
      default: return false;
    }
  }

  void FocusWindow(IntPtr hwnd) {
    if (hwnd == IntPtr.Zero) return;
    CN.ShowWindow(hwnd, 9);
    // Lift above other topmost windows, then take the foreground.
    try { CN.SetWindowPos(hwnd, (IntPtr)(-1), 0, 0, 0, 0, 0x0002 | 0x0001 | 0x0010); } catch { }
    for (int i = 0; i < 20; i++) {
      CN.KeyDown(0x12); Thread.Sleep(15); CN.KeyUp(0x12);
      CN.BringWindowToTop(hwnd);
      CN.SetForegroundWindow(hwnd);
      Thread.Sleep(100);
      if (CN.GetForegroundWindow() == hwnd) break;
    }
    Thread.Sleep(120);
  }

  /** Raise the window and report whether it really owns the foreground. */
  string RaiseWindow(IntPtr hwnd) {
    if (hwnd == IntPtr.Zero) return "err raise: brak okna";
    FocusWindow(hwnd);
    return CN.GetForegroundWindow() == hwnd ? "ok raised" : "warn: nie udalo sie wyniesc okna na wierzch";
  }

  /** Remove the topmost flag (cleanup after a macro that lifted a window). */
  void UnTopWindow(IntPtr hwnd) {
    if (hwnd == IntPtr.Zero) return;
    try { CN.SetWindowPos(hwnd, (IntPtr)(-2), 0, 0, 0, 0, 0x0002 | 0x0001 | 0x0010); } catch { }   // HWND_NOTOPMOST
  }

  void Glide(int tx, int ty, int durationMs) {
    EnsureVisible();
    double dist = Math.Sqrt((tx - x) * (tx - x) + (ty - y) * (ty - y));
    int dur = durationMs > 0 ? durationMs : (int)Math.Min(1400, Math.Max(220, dist / 1.6));
    var sw = Stopwatch.StartNew();
    double sx = x, sy = y;
    while (true) {
      double t = Math.Min(1, sw.Elapsed.TotalMilliseconds / dur);
      double e = t < 0.5 ? 2 * t * t : 1 - Math.Pow(-2 * t + 2, 2) / 2;
      x = (float)(sx + (tx - sx) * e);
      y = (float)(sy + (ty - sy) * e);
      Render();
      Application.DoEvents();
      if (t >= 1) break;
      Thread.Sleep(10);
    }
    x = tx; y = ty; Render();
  }

  void DragTo(int tx, int ty, string button, int durationMs, IntPtr target) {
    long mask = ButtonMask(button);
    // All moves must go to the same window that received the button-down (posting to
    // whatever is under the point mid-drag splits the gesture across windows).
    IntPtr fixedTarget = target != IntPtr.Zero ? target : PointHandle((int)x, (int)y, IntPtr.Zero);
    double dist = Math.Sqrt((tx - x) * (tx - x) + (ty - y) * (ty - y));
    int dur = durationMs > 0 ? durationMs : (int)Math.Min(1400, Math.Max(150, dist / 1.7));
    var sw = Stopwatch.StartNew();
    double sx = x, sy = y;
    while (true) {
      double t = Math.Min(1, sw.Elapsed.TotalMilliseconds / dur);
      double e = t < 0.5 ? 2 * t * t : 1 - Math.Pow(-2 * t + 2, 2) / 2;
      x = (float)(sx + (tx - sx) * e);
      y = (float)(sy + (ty - sy) * e);
      Render();
      PostMove(mask, fixedTarget);
      Application.DoEvents();
      if (t >= 1) break;
      Thread.Sleep(10);
    }
    x = tx; y = ty; Render(); PostMove(mask, fixedTarget);
  }

  IntPtr PointHandle(int sx, int sy, IntPtr forced) {
    if (forced != IntPtr.Zero) return forced;
    return CN.WindowFromPoint(new CN.POINT(sx, sy));
  }

  IntPtr MakeLParam(IntPtr hwnd, int sx, int sy) {
    var p = new CN.POINT(sx, sy);
    CN.ScreenToClient(hwnd, ref p);
    return (IntPtr)((p.Y << 16) | (p.X & 0xFFFF));
  }

  long ButtonMask(string button) {
    switch (button.ToLower()) {
      case "right": return MK_RBUTTON;
      case "middle": return MK_MBUTTON;
      case "x1": return MK_XBUTTON1;
      case "x2": return MK_XBUTTON2;
      default: return MK_LBUTTON;
    }
  }

  void PostMove(long mask, IntPtr target) {
    IntPtr h = PointHandle((int)x, (int)y, target);
    CN.PostMessage(h, WM_MOUSEMOVE, (IntPtr)mask, MakeLParam(h, (int)x, (int)y));
  }

  void PostButton(bool down, string button, IntPtr target) {
    long mask = ButtonMask(button);
    IntPtr h = PointHandle((int)x, (int)y, target);
    uint msg;
    IntPtr wparam = down ? (IntPtr)mask : IntPtr.Zero;
    switch (button.ToLower()) {
      case "right": msg = down ? WM_RBUTTONDOWN : WM_RBUTTONUP; break;
      case "middle": msg = down ? WM_MBUTTONDOWN : WM_MBUTTONUP; break;
      case "x1": case "x2":
        msg = down ? WM_XBUTTONDOWN : WM_XBUTTONUP;
        int xbtn = (button.ToLower() == "x1" ? 1 : 2) << 16;
        int state = down ? (int)mask : 0;
        wparam = (IntPtr)(xbtn | state);
        break;
      default: msg = down ? WM_LBUTTONDOWN : WM_LBUTTONUP; break;
    }
    CN.PostMessage(h, WM_MOUSEMOVE, (IntPtr)(down ? mask : 0), MakeLParam(h, (int)x, (int)y));
    CN.PostMessage(h, msg, wparam, MakeLParam(h, (int)x, (int)y));
    if (down) BeginRipple(button); else ReleaseRipple(button);
  }

  void PostClick(string button, bool dbl, IntPtr target) {
    IntPtr h = PointHandle((int)x, (int)y, target);
    long mask = ButtonMask(button);
    CN.PostMessage(h, WM_MOUSEMOVE, IntPtr.Zero, MakeLParam(h, (int)x, (int)y));
    PostButton(true, button, target);
    PostButton(false, button, target);
    if (dbl) {
      uint dblMsg;
      switch (button.ToLower()) {
        case "right": dblMsg = WM_RBUTTONDBLCLK; break;
        case "middle": dblMsg = WM_MBUTTONDBLCLK; break;
        case "x1": case "x2": dblMsg = WM_XBUTTONDBLCLK; break;
        default: dblMsg = WM_LBUTTONDBLCLK; break;
      }
      BeginRipple(button);
      CN.PostMessage(h, dblMsg, (IntPtr)mask, MakeLParam(h, (int)x, (int)y));
      PostButton(false, button, target);
    }
  }

  void RealClick(string button, bool dbl, bool restore) {
    CN.POINT original;
    CN.GetCursorPos(out original);
    var vs = SystemInformation.VirtualScreen;
    int nx = (int)((x / vs.Width) * 65535);
    int ny = (int)((y / vs.Height) * 65535);
    CN.SetCursorPos((int)x, (int)y);
    uint downFlag, upFlag;
    uint xdata = 0;
    switch (button.ToLower()) {
      case "right": downFlag = MOUSEEVENTF_RIGHTDOWN; upFlag = MOUSEEVENTF_RIGHTUP; break;
      case "middle": downFlag = MOUSEEVENTF_MIDDLEDOWN; upFlag = MOUSEEVENTF_MIDDLEUP; break;
      case "x1": downFlag = MOUSEEVENTF_XDOWN; upFlag = MOUSEEVENTF_XUP; xdata = 1; break;
      case "x2": downFlag = MOUSEEVENTF_XDOWN; upFlag = MOUSEEVENTF_XUP; xdata = 2; break;
      default: downFlag = MOUSEEVENTF_LEFTDOWN; upFlag = MOUSEEVENTF_LEFTUP; break;
    }
    CN.MouseInput(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, nx, ny, 0);
    Thread.Sleep(30);
    SendRealButtonDown(button, downFlag, xdata);
    Thread.Sleep(30);
    SendRealButtonUp(button, upFlag, xdata);
    if (dbl) {
      Thread.Sleep(60);
      SendRealButtonDown(button, downFlag, xdata);
      Thread.Sleep(30);
      SendRealButtonUp(button, upFlag, xdata);
    }
    if (restore) { Thread.Sleep(60); CN.SetCursorPos(original.X, original.Y); }
  }

  /** Button flags for SendInput (down/up/xdata). */
  static void ButtonFlags(string button, out uint downFlag, out uint upFlag, out uint xdata) {
    xdata = 0;
    switch (button.ToLower()) {
      case "right": downFlag = MOUSEEVENTF_RIGHTDOWN; upFlag = MOUSEEVENTF_RIGHTUP; break;
      case "middle": downFlag = MOUSEEVENTF_MIDDLEDOWN; upFlag = MOUSEEVENTF_MIDDLEUP; break;
      case "x1": downFlag = MOUSEEVENTF_XDOWN; upFlag = MOUSEEVENTF_XUP; xdata = 1; break;
      case "x2": downFlag = MOUSEEVENTF_XDOWN; upFlag = MOUSEEVENTF_XUP; xdata = 2; break;
      default: downFlag = MOUSEEVENTF_LEFTDOWN; upFlag = MOUSEEVENTF_LEFTUP; break;
    }
  }

  void SendRealButtonDown(string button, uint downFlag, uint data) {
    CN.MouseInput(downFlag, 0, 0, data);
    BeginRipple(button);
  }

  void SendRealButtonUp(string button, uint upFlag, uint data) {
    CN.MouseInput(upFlag, 0, 0, data);
    ReleaseRipple(button);
  }

  /** Move the REAL cursor with SendInput (absolute, virtual-desktop coords). */
  static void RealMoveTo(int sx, int sy) {
    var vs = SystemInformation.VirtualScreen;
    int nx = (int)(((sx - vs.X) * 65535.0) / Math.Max(1, vs.Width - 1));
    int ny = (int)(((sy - vs.Y) * 65535.0) / Math.Max(1, vs.Height - 1));
    CN.MouseInput(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, nx, ny, 0);
  }

  /**
   * Real (SendInput) drag: press at the start, interpolate, release.
   * Posted WM_MOUSE* drags are ignored by modern apps (WinUI / WM_POINTER), so this
   * is the reliable path. Moves the user's real cursor; optionally restores it.
   */
  void RealDrag(int x1, int y1, int x2, int y2, string button, int durationMs, bool restore) {
    CN.POINT original;
    CN.GetCursorPos(out original);
    uint downFlag, upFlag, xdata;
    ButtonFlags(button, out downFlag, out upFlag, out xdata);
    double dist = Math.Sqrt((double)(x2 - x1) * (x2 - x1) + (double)(y2 - y1) * (y2 - y1));
    int dur = durationMs > 0 ? durationMs : (int)Math.Min(1600, Math.Max(180, dist / 1.6));
    Glide(x1, y1, 0);
    CN.SetCursorPos(x1, y1);
    Thread.Sleep(70);
    SendRealButtonDown(button, downFlag, xdata);
    Thread.Sleep(70);
    var sw = Stopwatch.StartNew();
    while (true) {
      double t = Math.Min(1, sw.Elapsed.TotalMilliseconds / dur);
      double e = t < 0.5 ? 2 * t * t : 1 - Math.Pow(-2 * t + 2, 2) / 2;
      x = (float)(x1 + (x2 - x1) * e);
      y = (float)(y1 + (y2 - y1) * e);
      Render();
      RealMoveTo((int)Math.Round(x), (int)Math.Round(y));
      Application.DoEvents();
      if (t >= 1) break;
      Thread.Sleep(10);
    }
    x = x2; y = y2; Render();
    RealMoveTo(x2, y2);
    Thread.Sleep(40);
    SendRealButtonUp(button, upFlag, xdata);
    if (restore) { Thread.Sleep(90); CN.SetCursorPos(original.X, original.Y); }
  }

  /** Real freehand path (draw): press at the first point, move through all points, release. */
  void RealDraw(List<PointF> pts, int stepMs, bool restore) {
    CN.POINT original;
    CN.GetCursorPos(out original);
    uint downFlag, upFlag, xdata;
    ButtonFlags("left", out downFlag, out upFlag, out xdata);
    x = pts[0].X; y = pts[0].Y; Render();
    CN.SetCursorPos((int)pts[0].X, (int)pts[0].Y);
    Thread.Sleep(70);
    SendRealButtonDown("left", downFlag, xdata);
    Thread.Sleep(60);
    for (int i = 1; i < pts.Count; i++) {
      x = pts[i].X; y = pts[i].Y; Render();
      RealMoveTo((int)pts[i].X, (int)pts[i].Y);
      Application.DoEvents();
      if (stepMs > 0) Thread.Sleep(stepMs);
    }
    Thread.Sleep(40);
    SendRealButtonUp("left", upFlag, xdata);
    if (restore) { Thread.Sleep(90); CN.SetCursorPos(original.X, original.Y); }
  }

  // ------------------------------------------------------------------
  // Sequence (macro): a whole planned batch of steps in ONE command —
  // no round trips, tiny gaps, the agent cursor still animates on screen.
  // ------------------------------------------------------------------
  static readonly Dictionary<string, ushort> SeqKeys = new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase) {
    { "enter", 0x0D }, { "return", 0x0D }, { "tab", 0x09 }, { "space", 0x20 }, { "backspace", 0x08 }, { "bksp", 0x08 },
    { "delete", 0x2E }, { "del", 0x2E }, { "esc", 0x1B }, { "escape", 0x1B },
    { "up", 0x26 }, { "down", 0x28 }, { "left", 0x25 }, { "right", 0x27 },
    { "home", 0x24 }, { "end", 0x23 }, { "pageup", 0x21 }, { "pagedown", 0x22 }, { "insert", 0x2D },
    { "ctrl", 0x11 }, { "control", 0x11 }, { "alt", 0x12 }, { "shift", 0x10 }, { "win", 0x5B },
    { "plus", 0xBB }, { "minus", 0xBD }, { "comma", 0xBC }, { "period", 0xBE }, { "slash", 0xBF },
    { "semicolon", 0xBA }, { "quote", 0xDE }, { "backslash", 0xDC }, { "bracketleft", 0xDB },
    { "bracketright", 0xDD }, { "grave", 0xC0 }
  };

  void WaitWithRipple(int ms) {
    var timer = Stopwatch.StartNew();
    while (timer.ElapsedMilliseconds < ms) {
      if (UpdateRipple()) Render();
      Application.DoEvents();
      Thread.Sleep(Math.Min(10, Math.Max(1, ms - (int)timer.ElapsedMilliseconds)));
    }
    if (UpdateRipple()) Render();
  }

  static ushort SeqKeyVk(string name) {
    name = name.Trim().ToLower();
    ushort vk;
    if (SeqKeys.TryGetValue(name, out vk)) return vk;
    if (name.Length >= 2 && name[0] == 'f') {
      int n;
      if (int.TryParse(name.Substring(1), out n) && n >= 1 && n <= 24) return (ushort)(0x70 + n - 1);
    }
    if (name.Length == 1) {
      short info = CN.VkKeyScanW(name[0]);
      if (info != -1) return (ushort)(info & 0xFF);
    }
    return 0;
  }

  /** Real keystrokes (SendInput) for a combo like "ctrl+s". */
  void SeqComboReal(string combo, int gap) {
    ReleaseModifiers();
    var parts = combo.ToLower().Split('+');
    ushort vk = SeqKeyVk(parts[parts.Length - 1]);
    if (vk == 0) return;
    var mods = new List<ushort>();
    for (int i = 0; i < parts.Length - 1; i++) {
      switch (parts[i].Trim()) {
        case "ctrl": case "control": mods.Add(0x11); break;
        case "alt": mods.Add(0x12); break;
        case "shift": mods.Add(0x10); break;
        case "win": case "cmd": mods.Add(0x5B); break;
      }
    }
    foreach (var m in mods) { CN.SendKey(m, 0, 0x0000); Thread.Sleep(12); }
    CN.SendKey(vk, 0, 0x0000);
    Thread.Sleep(25);
    CN.SendKey(vk, 0, 0x0002);
    for (int i = mods.Count - 1; i >= 0; i--) { Thread.Sleep(12); CN.SendKey(mods[i], 0, 0x0002); }
    if (gap > 0) Thread.Sleep(gap);
  }

  /** Posted keystrokes to a window (no focus needed). */
  void SeqComboPosted(string combo, IntPtr win, int gap) {
    if (win == IntPtr.Zero) { SeqComboReal(combo, gap); return; }
    var parts = combo.ToLower().Split('+');
    ushort vk = SeqKeyVk(parts[parts.Length - 1]);
    if (vk == 0) return;
    var mods = new List<ushort>();
    for (int i = 0; i < parts.Length - 1; i++) {
      switch (parts[i].Trim()) {
        case "ctrl": case "control": mods.Add(0x11); break;
        case "alt": mods.Add(0x12); break;
        case "shift": mods.Add(0x10); break;
        case "win": case "cmd": mods.Add(0x5B); break;
      }
    }
    foreach (var m in mods) CN.PostMessage(win, WM_KEYDOWN, (IntPtr)m, IntPtr.Zero);
    CN.PostMessage(win, WM_KEYDOWN, (IntPtr)vk, IntPtr.Zero);
    CN.PostMessage(win, WM_KEYUP, (IntPtr)vk, IntPtr.Zero);
    for (int i = mods.Count - 1; i >= 0; i--) CN.PostMessage(win, WM_KEYUP, (IntPtr)mods[i], IntPtr.Zero);
    if (gap > 0) Thread.Sleep(gap);
  }

  /** Release stuck modifiers (the foreground trick presses Alt; a lost key-up breaks typing). */
  static void ReleaseModifiers() {
    ushort[] mods = { 0x11, 0x12, 0x10, 0x5B, 0x5C };   // ctrl, alt, shift, lwin, rwin
    foreach (ushort m in mods) CN.SendKey(m, 0, 0x0002);
  }

  /** Real typing (SendInput unicode; \n -> Enter, \t -> Tab). */
  void SeqTypeReal(string text, int charDelay) {
    ReleaseModifiers();
    foreach (char c in text) {
      if (c == '\n') { SeqComboReal("enter", 0); }
      else if (c == '\t') { SeqComboReal("tab", 0); }
      else {
        CN.SendKey(0, (ushort)c, 0x0004);
        Thread.Sleep(4);
        CN.SendKey(0, (ushort)c, 0x0006);
      }
      if (charDelay > 0) Thread.Sleep(charDelay);
    }
  }

  /** Posted typing into a window (WM_CHAR, works without focus). */
  void SeqTypePosted(string text, IntPtr win, int charDelay) {
    if (win == IntPtr.Zero) { SeqTypeReal(text, charDelay); return; }
    foreach (char c in text) {
      if (c == '\n') {
        CN.PostMessage(win, WM_KEYDOWN, (IntPtr)0x0D, IntPtr.Zero);
        CN.PostMessage(win, WM_KEYUP, (IntPtr)0x0D, IntPtr.Zero);
      } else {
        CN.PostMessage(win, WM_CHAR, (IntPtr)c, IntPtr.Zero);
      }
      if (charDelay > 0) Thread.Sleep(charDelay);
    }
  }

  /** Run a whole step list; returns a short log. */
  string RunSequence(string script) {
    int gap = 80, charDelay = 28;
    int maxSeconds = 300;                 // hard limit so a stuck macro can never hang the daemon/agent
    IntPtr win = IntPtr.Zero;
    int steps = 0;
    var errors = new List<string>();
    int deadline = Environment.TickCount + maxSeconds * 1000;
    foreach (string rawLine in script.Split('\n')) {
      string line = rawLine.Trim();
      if (line.Length == 0 || line.StartsWith("#")) continue;
      string[] tok = line.Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
      string cmd = tok[0].ToLower();
      if (Environment.TickCount > deadline) {
        errors.Add("PRZEKROCZONO LIMIT CZASU (" + maxSeconds + " s) — makro przerwane, demon nadal działa");
        break;
      }
      try {
        switch (cmd) {
          case "maxtime": maxSeconds = Math.Max(5, Math.Min(3600, int.Parse(tok[1]))); deadline = Environment.TickCount + maxSeconds * 1000; break;
          case "gap": gap = int.Parse(tok[1]); break;
          case "chardelay": charDelay = int.Parse(tok[1]); break;
          case "win": win = (IntPtr)long.Parse(tok[1]); break;
          case "focus": FocusWindow((IntPtr)long.Parse(tok[1])); break;
          case "raise": {
            string rr = RaiseWindow((IntPtr)long.Parse(tok[1]));
            if (rr.StartsWith("warn")) errors.Add("raise: " + rr);
            break;
          }
          case "untop": UnTopWindow((IntPtr)long.Parse(tok[1])); break;
          case "wait": WaitWithRipple(int.Parse(tok[1])); break;
          case "move": {
            int mx = int.Parse(tok[1]), my = int.Parse(tok[2]);
            int md = 0;
            bool mreal = false;
            for (int i = 3; i < tok.Length; i++) {
              if (tok[i] == "real") mreal = true;
              else int.TryParse(tok[i], out md);
            }
            Glide(mx, my, md);
            if (mreal) RealMoveTo(mx, my);
            break;
          }
          case "click": case "dclick": {
            int cx = int.Parse(tok[1]), cy = int.Parse(tok[2]);
            string btn = tok.Length > 3 ? tok[3] : "left";
            string mode = tok.Length > 4 ? tok[4] : "messages";
            Glide(cx, cy, tok.Length > 5 ? int.Parse(tok[5]) : 0);
            bool dbl = cmd == "dclick";
            if (mode == "real") RealClick(btn, dbl, false);   // leave the cursor there: restoring it closes hover menus
            else PostClick(btn, dbl, win);
            break;
          }
          case "drag": {
            int x1 = int.Parse(tok[1]), y1 = int.Parse(tok[2]), x2 = int.Parse(tok[3]), y2 = int.Parse(tok[4]);
            string btn = tok.Length > 5 ? tok[5] : "left";
            int dur = tok.Length > 6 ? int.Parse(tok[6]) : 0;
            string mode = tok.Length > 7 ? tok[7] : "real";
            if (mode == "real") RealDrag(x1, y1, x2, y2, btn, dur, false);
            else {
              Glide(x1, y1, dur);
              PostButton(true, btn, win);
              DragTo(x2, y2, btn, dur, win);
              PostButton(false, btn, win);
            }
            break;
          }
          case "down": case "up": {
            string btn = tok.Length > 1 ? tok[1] : "left";
            string mode = tok.Length > 2 ? tok[2] : "messages";
            if (mode == "real") {
              uint d, u, xd;
              ButtonFlags(btn, out d, out u, out xd);
              CN.SetCursorPos((int)x, (int)y);
              Thread.Sleep(40);
              if (cmd == "down") SendRealButtonDown(btn, d, xd);
              else SendRealButtonUp(btn, u, xd);
            } else PostButton(cmd == "down", btn, win);
            break;
          }
          case "scroll": PostWheel(int.Parse(tok[1]), win); break;
          case "draw": {
            var pts = new List<PointF>();
            for (int i = 1; i + 1 < tok.Length; i += 2) pts.Add(new PointF(int.Parse(tok[i]), int.Parse(tok[i + 1])));
            if (pts.Count >= 2) RealDraw(pts, 14, false);
            break;
          }
          case "type": SeqTypeReal(Encoding.UTF8.GetString(Convert.FromBase64String(tok[1])), charDelay); break;
          case "text": SeqTypePosted(Encoding.UTF8.GetString(Convert.FromBase64String(tok[1])), win, charDelay); break;
          case "keys": SeqComboReal(tok[1], 0); break;
          case "keyp": SeqComboPosted(tok[1], win, 0); break;
          default: errors.Add("nieznany krok '" + cmd + "'"); continue;
        }
        steps++;
      } catch (Exception ex) {
        errors.Add(cmd + ": " + ex.Message);
      }
      if (gap > 0) WaitWithRipple(gap);
    }
    string res = "ok " + steps + " krokow, gap " + gap + " ms";
    if (errors.Count > 0) res += " | bledy: " + string.Join("; ", errors.ToArray());
    return res;
  }

  /**
   * Human-like click: the real cursor travels in many small steps (like a hand),
   * settles with a micro-move, then presses/releases with a realistic duration.
   * Indistinguishable from a user click for normal apps (it IS OS-level input).
   */
  void HumanClick(int tx, int ty, string button, bool dbl, bool restore) {
    CN.POINT original;
    CN.GetCursorPos(out original);
    uint downFlag, upFlag, xdata;
    ButtonFlags(button, out downFlag, out upFlag, out xdata);
    var rnd = new Random();
    int sx = original.X, sy = original.Y;
    double dist = Math.Sqrt((double)(tx - sx) * (tx - sx) + (double)(ty - sy) * (ty - sy));
    int steps = (int)Math.Max(14, Math.Min(48, dist / 28));
    for (int i = 1; i <= steps; i++) {
      double t = i / (double)steps;
      double e = t < 0.5 ? 2 * t * t : 1 - Math.Pow(-2 * t + 2, 2) / 2;
      int nx = (int)Math.Round(sx + (tx - sx) * e) + rnd.Next(-1, 2);
      int ny = (int)Math.Round(sy + (ty - sy) * e) + rnd.Next(-1, 2);
      RealMoveTo(nx, ny);
      x = nx; y = ny; Render();
      Application.DoEvents();
      Thread.Sleep(7 + rnd.Next(0, 9));
    }
    RealMoveTo(tx, ty);
    x = tx; y = ty; Render();
    Thread.Sleep(45 + rnd.Next(0, 70));           // human settle
    RealMoveTo(tx + rnd.Next(-1, 2), ty + rnd.Next(-1, 2));   // micro correction
    Thread.Sleep(20 + rnd.Next(0, 35));
    SendRealButtonDown(button, downFlag, xdata);
    Thread.Sleep(55 + rnd.Next(0, 60));           // press duration
    SendRealButtonUp(button, upFlag, xdata);
    if (dbl) {
      Thread.Sleep(55 + rnd.Next(0, 45));
      SendRealButtonDown(button, downFlag, xdata);
      Thread.Sleep(40 + rnd.Next(0, 40));
      SendRealButtonUp(button, upFlag, xdata);
    }
    if (restore) { Thread.Sleep(70 + rnd.Next(0, 60)); CN.SetCursorPos(original.X, original.Y); }
  }

  void PostWheel(int amount, IntPtr target) {    IntPtr h = PointHandle((int)x, (int)y, target);
    uint wparam = (uint)((amount * 120) << 16);
    IntPtr lparam = (IntPtr)(((int)y << 16) | ((int)x & 0xFFFF));
    CN.PostMessage(h, WM_MOUSEWHEEL, (IntPtr)wparam, lparam);
  }

  // ------------------------------------------------------------------
  // UI Automation: precise element-level control (refs like the browser)
  // ------------------------------------------------------------------
  readonly Dictionary<int, AutomationElement> uiRefs = new Dictionary<int, AutomationElement>();
  int uiNextRef = 1;

  static string Esc(string s) {
    if (s == null) return "";
    var sb = new StringBuilder();
    foreach (char c in s) {
      switch (c) {
        case '"': sb.Append("\\\""); break;
        case '\\': sb.Append("\\\\"); break;
        case '\n': sb.Append("\\n"); break;
        case '\r': sb.Append("\\r"); break;
        case '\t': sb.Append("\\t"); break;
        default:
          if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
          else sb.Append(c);
          break;
      }
    }
    return sb.ToString();
  }

  static string Json(bool ok, string content = null, string result = null, string error = null, int count = 0) {
    var sb = new StringBuilder();
    sb.Append("{\"ok\":").Append(ok ? "true" : "false");
    if (content != null) sb.Append(",\"content\":\"").Append(Esc(content)).Append("\"");
    if (result != null) sb.Append(",\"result\":\"").Append(Esc(result)).Append("\"");
    if (error != null) sb.Append(",\"error\":\"").Append(Esc(error)).Append("\"");
    sb.Append(",\"count\":").Append(count).Append("}");
    return sb.ToString();
  }

  static string TypeName(AutomationElement e) {
    try {
      return e.Current.ControlType.ProgrammaticName.Replace("ControlType.", "");
    } catch { return "Unknown"; }
  }

  AutomationElement UiRoot(IntPtr hwnd) {
    return hwnd == IntPtr.Zero ? AutomationElement.RootElement : AutomationElement.FromHandle(hwnd);
  }

  static string Describe(AutomationElement e) {
    try {
      var c = e.Current;
      var sb = new StringBuilder();
      sb.Append("type=").Append(TypeName(e));
      sb.Append(" name=\"").Append(c.Name ?? "").Append("\"");
      if (!string.IsNullOrEmpty(c.AutomationId)) sb.Append(" id=").Append(c.AutomationId);
      if (!string.IsNullOrEmpty(c.ClassName)) sb.Append(" class=").Append(c.ClassName);
      sb.Append(" enabled=").Append(c.IsEnabled ? "1" : "0");
      sb.Append(" offscreen=").Append(c.IsOffscreen ? "1" : "0");
      var r = c.BoundingRectangle;
      if (!r.IsEmpty) sb.Append(" rect=").Append((int)r.X).Append(",").Append((int)r.Y).Append(",").Append((int)r.Width).Append(",").Append((int)r.Height);
      object pattern;
      if (e.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) sb.Append(" value=\"").Append(((ValuePattern)pattern).Current.Value ?? "").Append("\"");
      if (e.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) sb.Append(" toggle=").Append(((TogglePattern)pattern).Current.ToggleState);
      if (e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) sb.Append(" expanded=").Append(((ExpandCollapsePattern)pattern).Current.ExpandCollapseState);
      if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) sb.Append(" selected=").Append(((SelectionItemPattern)pattern).Current.IsSelected ? "1" : "0");
      var pats = new List<string>();
      if (e.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) pats.Add("invoke");
      if (e.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) pats.Add("value");
      if (e.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) pats.Add("toggle");
      if (e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) pats.Add("expand");
      if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) pats.Add("select");
      if (e.TryGetCurrentPattern(ScrollItemPattern.Pattern, out pattern)) pats.Add("scrollIntoView");
      if (e.TryGetCurrentPattern(RangeValuePattern.Pattern, out pattern)) pats.Add("range");
      if (pats.Count > 0) sb.Append(" patterns=").Append(string.Join(",", pats.ToArray()));
      return sb.ToString();
    } catch (Exception ex) { return "error: " + ex.Message; }
  }

  void UiLine(AutomationElement e, int level, StringBuilder sb) {
    try {
      var c = e.Current;
      int id = uiNextRef++;
      uiRefs[id] = e;
      sb.Append(new string(' ', level * 2)).Append("@u").Append(id).Append(" [").Append(TypeName(e)).Append("] \"")
        .Append(c.Name ?? "").Append('"');
      if (!string.IsNullOrEmpty(c.AutomationId)) sb.Append(" [id=").Append(c.AutomationId).Append(']');
      var r = c.BoundingRectangle;
      if (!r.IsEmpty) sb.Append(" (").Append((int)r.X).Append(',').Append((int)r.Y).Append(' ').Append((int)r.Width).Append('x').Append((int)r.Height).Append(')');
      if (!c.IsEnabled) sb.Append(" disabled");
      if (c.IsOffscreen) sb.Append(" offscreen");
      sb.Append('\n');
    } catch { }
  }

  void UiWalk(AutomationElement e, int level, int maxDepth, int max, ref int scanned, StringBuilder sb) {
    if (scanned >= max || level > maxDepth) return;
    UiLine(e, level, sb);
    scanned++;
    try {
      var walker = TreeWalker.ControlViewWalker;
      var child = walker.GetFirstChild(e);
      while (child != null && scanned < max) {
        UiWalk(child, level + 1, maxDepth, max, ref scanned, sb);
        child = walker.GetNextSibling(child);
      }
    } catch { }
  }

  public string UiTree(IntPtr hwnd, int depth, int max) {
    uiRefs.Clear();
    uiNextRef = 1;
    var sb = new StringBuilder();
    int scanned = 0;
    try {
      UiWalk(UiRoot(hwnd), 0, depth, max, ref scanned, sb);
      return Json(true, content: sb.ToString(), count: scanned);
    } catch (Exception ex) {
      return Json(false, error: ex.Message);
    }
  }

  public string UiFind(IntPtr hwnd, string name, string type, int max) {
    uiRefs.Clear();
    uiNextRef = 1;
    var sb = new StringBuilder();
    int found = 0;
    int scanned = 0;
    string needle = (name ?? "").ToLowerInvariant();
    string typeNeedle = (type ?? "").ToLowerInvariant();
    try {
      var queue = new Queue<AutomationElement>();
      queue.Enqueue(UiRoot(hwnd));
      while (queue.Count > 0 && found < max && scanned < 20000) {
        var e = queue.Dequeue();
        scanned++;
        bool match = true;
        string ename = "", etype = TypeName(e);
        try { ename = (e.Current.Name ?? "").ToLowerInvariant(); } catch { }
        if (needle.Length > 0 && !ename.Contains(needle)) match = false;
        if (typeNeedle.Length > 0 && !etype.ToLowerInvariant().Contains(typeNeedle)) match = false;
        if (match) {
          UiLine(e, 0, sb);
          found++;
        }
        try {
          var walker = TreeWalker.ControlViewWalker;
          var child = walker.GetFirstChild(e);
          while (child != null && queue.Count < 4000) {
            queue.Enqueue(child);
            child = walker.GetNextSibling(child);
          }
        } catch { }
      }
      return Json(true, content: sb.ToString(), count: found);
    } catch (Exception ex) {
      return Json(false, error: ex.Message);
    }
  }

  IntPtr TopLevelWindow(AutomationElement e) {
    try {
      var walker = TreeWalker.ControlViewWalker;
      var current = e;
      while (true) {
        var parent = walker.GetParent(current);
        if (parent == null || parent == AutomationElement.RootElement) break;
        current = parent;
      }
      return (IntPtr)current.Current.NativeWindowHandle;
    } catch { return IntPtr.Zero; }
  }

  string ClickElement(AutomationElement e) {
    try {
      var c = e.Current;
      object pattern;
      if (e.TryGetCurrentPattern(ScrollItemPattern.Pattern, out pattern)) {
        try { ((ScrollItemPattern)pattern).ScrollIntoView(); Thread.Sleep(120); } catch { }
      }
      if (e.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) {
        ((InvokePattern)pattern).Invoke();
        return Json(true, result: "invoke pattern");
      }
      if (e.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) {
        ((TogglePattern)pattern).Toggle();
        return Json(true, result: "toggle pattern");
      }
      if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) {
        ((SelectionItemPattern)pattern).Select();
        return Json(true, result: "select pattern");
      }
      var r = e.Current.BoundingRectangle;
      if (r.IsEmpty) return Json(false, error: "element has no bounds (offscreen?) and no invoke pattern");
      int cx = (int)(r.X + r.Width / 2), cy = (int)(r.Y + r.Height / 2);
      IntPtr win = TopLevelWindow(e);
      Glide(cx, cy, 0);
      PostClick("left", false, win);
      return Json(true, result: "clicked at " + cx + "," + cy + " (window " + win.ToInt64() + ")");
    } catch (Exception ex) {
      return Json(false, error: ex.Message);
    }
  }

  public string UiAct(int id, string action, string value) {
    AutomationElement e;
    if (!uiRefs.TryGetValue(id, out e)) return Json(false, error: "stale/null ref — run ui-tree or ui-find again");
    try {
      object pattern;
      switch ((action ?? "").ToLower()) {
        case "read": return Json(true, result: Describe(e));
        case "click":
        case "invoke": return ClickElement(e);
        case "focus": e.SetFocus(); return Json(true, result: "focused");
        case "set_value":
          if (e.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) {
            ((ValuePattern)pattern).SetValue(value ?? "");
            return Json(true, result: "value set");
          }
          return Json(false, error: "element has no ValuePattern");
        case "get_value":
          if (e.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) return Json(true, result: ((ValuePattern)pattern).Current.Value);
          return Json(true, result: Describe(e));
        case "text":
          if (e.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) {
            try { return Json(true, result: ((TextPattern)pattern).DocumentRange.GetText(-1)); }
            catch (Exception ex) { return Json(false, error: ex.Message); }
          }
          return Json(false, error: "element has no TextPattern");
        case "toggle":
          if (e.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) {
            ((TogglePattern)pattern).Toggle();
            return Json(true, result: "toggled -> " + ((TogglePattern)pattern).Current.ToggleState);
          }
          return Json(false, error: "element has no TogglePattern");
        case "select":
          if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) {
            ((SelectionItemPattern)pattern).Select();
            return Json(true, result: "selected");
          }
          return Json(false, error: "element has no SelectionItemPattern");
        case "expand":
          if (e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) {
            ((ExpandCollapsePattern)pattern).Expand();
            return Json(true, result: "expanded");
          }
          return Json(false, error: "element has no ExpandCollapsePattern");
        case "collapse":
          if (e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) {
            ((ExpandCollapsePattern)pattern).Collapse();
            return Json(true, result: "collapsed");
          }
          return Json(false, error: "element has no ExpandCollapsePattern");
        case "scroll_into_view":
          if (e.TryGetCurrentPattern(ScrollItemPattern.Pattern, out pattern)) {
            ((ScrollItemPattern)pattern).ScrollIntoView();
            return Json(true, result: "scrolled into view");
          }
          return Json(false, error: "element has no ScrollItemPattern");
        case "set_range":
          if (e.TryGetCurrentPattern(RangeValuePattern.Pattern, out pattern)) {
            ((RangeValuePattern)pattern).SetValue(double.Parse(value ?? "0", System.Globalization.CultureInfo.InvariantCulture));
            return Json(true, result: "range set");
          }
          return Json(false, error: "element has no RangeValuePattern");
        default:
          return Json(false, error: "unknown ui action '" + action + "'");
      }
    } catch (Exception ex) {
      return Json(false, error: ex.Message);
    }
  }

  public string UiHover(int id) {
    AutomationElement e;
    if (!uiRefs.TryGetValue(id, out e)) return Json(false, error: "stale/null ref — run ui-tree or ui-find again");
    try {
      var r = e.Current.BoundingRectangle;
      if (r.IsEmpty) return Json(false, error: "element has no bounds");
      int cx = (int)(r.X + r.Width / 2), cy = (int)(r.Y + r.Height / 2);
      Glide(cx, cy, 0);
      return Json(true, result: cx + "," + cy);
    } catch (Exception ex) {
      return Json(false, error: ex.Message);
    }
  }

  public string UiDrag(int fromId, int toId) {
    AutomationElement a, b;
    if (!uiRefs.TryGetValue(fromId, out a)) return Json(false, error: "stale/null ref (from) — run ui-tree again");
    if (!uiRefs.TryGetValue(toId, out b)) return Json(false, error: "stale/null ref (to) — run ui-tree again");
    try {
      var ra = a.Current.BoundingRectangle;
      var rb = b.Current.BoundingRectangle;
      if (ra.IsEmpty || rb.IsEmpty) return Json(false, error: "element has no bounds");
      int ax = (int)(ra.X + ra.Width / 2), ay = (int)(ra.Y + ra.Height / 2);
      int bx = (int)(rb.X + rb.Width / 2), by = (int)(rb.Y + rb.Height / 2);
      IntPtr win = TopLevelWindow(a);
      // Real input: element-to-element drags are usually OLE drag&drop, which never
      // reacts to posted messages. Raise the window so the real drag lands on it.
      if (win != IntPtr.Zero) FocusWindow(win);
      RealDrag(ax, ay, bx, by, "left", 0, true);
      return Json(true, result: "dragged " + ax + "," + ay + " -> " + bx + "," + by);
    } catch (Exception ex) {
      return Json(false, error: ex.Message);
    }
  }

  /** Rounded rectangle path. */
  static GraphicsPath RoundedRect(RectangleF r, float radius) {
    float d = Math.Max(1f, radius * 2);
    var path = new GraphicsPath();
    path.AddArc(r.X, r.Y, d, d, 180, 90);
    path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
    path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
    path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
    path.CloseFigure();
    return path;
  }

  /** Multiply the alpha of pixels inside an ellipse by a smoothstep falloff (1 at the centre -> 0 at the edge). */
  static void SoftEraseEllipse(Bitmap bmp, float cx, float cy, float rx, float ry) {
    int x0 = Math.Max(0, (int)(cx - rx)), x1 = Math.Min(bmp.Width - 1, (int)(cx + rx));
    int y0 = Math.Max(0, (int)(cy - ry)), y1 = Math.Min(bmp.Height - 1, (int)(cy + ry));
    if (x1 < x0 || y1 < y0) return;
    var rect = new Rectangle(0, 0, bmp.Width, bmp.Height);
    var data = bmp.LockBits(rect, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
    try {
      int stride = data.Stride;
      int bytes = Math.Abs(stride) * bmp.Height;
      var buf = new byte[bytes];
      Marshal.Copy(data.Scan0, buf, 0, bytes);
      for (int y = y0; y <= y1; y++) {
        float dy = (y - cy) / ry;
        int row = y * stride;
        for (int x = x0; x <= x1; x++) {
          float dx = (x - cx) / rx;
          float d = (float)Math.Sqrt(dx * dx + dy * dy);
          if (d >= 1f) continue;
          float k = 1f - d;
          float m = k * k * (3f - 2f * k);          // smoothstep
          int idx = row + x * 4 + 3;                // BGRA in memory -> alpha byte
          buf[idx] = (byte)(buf[idx] * (1f - m));
        }
      }
      Marshal.Copy(buf, 0, data.Scan0, bytes);
    } finally {
      bmp.UnlockBits(data);
    }
  }

  /** True when the monitor's current backdrop is light (so the frame must be dark). */
  static bool IsLightBackdrop(Rectangle mon) {
    try {
      // Small patches near the edges and in the centre: the frame sits above all
      // windows, so what matters is the colour directly underneath it.
      int pw = Math.Max(16, Math.Min(64, mon.Width / 12));
      int ph = Math.Max(12, Math.Min(48, mon.Height / 12));
      double[] fx = { 0.03, 0.5, 0.97 };
      double[] fy = { 0.05, 0.5, 0.95 };
      double sum = 0;
      int count = 0;
      using (var shot = new Bitmap(pw, ph, PixelFormat.Format32bppArgb))
      using (var g = Graphics.FromImage(shot)) {
        var rect = new Rectangle(0, 0, pw, ph);
        for (int iy = 0; iy < fy.Length; iy++) {
          for (int ix = 0; ix < fx.Length; ix++) {
            int sx = mon.X + (int)(mon.Width * fx[ix]) - pw / 2;
            int sy = mon.Y + (int)(mon.Height * fy[iy]) - ph / 2;
            sx = Math.Max(mon.X, Math.Min(mon.Right - pw, sx));
            sy = Math.Max(mon.Y, Math.Min(mon.Bottom - ph, sy));
            g.CopyFromScreen(sx, sy, 0, 0, new Size(pw, ph), CopyPixelOperation.SourceCopy);
            var data = shot.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            try {
              int stride = data.Stride;
              var buf = new byte[stride * ph];
              Marshal.Copy(data.Scan0, buf, 0, buf.Length);
              for (int y = 0; y < ph; y++) {
                int row = y * stride;
                for (int x = 0; x < pw; x++) {
                  int k = row + x * 4;
                  sum += 0.2126 * buf[k + 2] + 0.7152 * buf[k + 1] + 0.0722 * buf[k];
                  count++;
                }
              }
            } finally { shot.UnlockBits(data); }
          }
        }
      }
      if (count == 0) return true;
      return sum / count >= 150.0;
    } catch {
      // Capture blocked (secure desktop, remote session): follow the Windows app theme.
      try {
        object v = Microsoft.Win32.Registry.GetValue(
          @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
          "AppsUseLightTheme", 1);
        return Convert.ToInt32(v) != 0;
      } catch { return true; }
    }
  }

  /** Warm Sir Code glow frame per monitor + caption on each monitor (mixed-size setups). */
  static Bitmap MakeBorderBitmap(int w, int h, string caption, Rectangle[] monitors, int ox, int oy, bool lightBackdrop) {
    var bmp = new Bitmap(Math.Max(2, w), Math.Max(2, h), PixelFormat.Format32bppArgb);
    if (monitors == null || monitors.Length == 0) monitors = new Rectangle[] { new Rectangle(ox, oy, w, h) };

    Color glow, core, captionColor, halo;
    if (lightBackdrop) {
      // Light desktop: deep rust from Sir Code's light accent.
      glow = Color.FromArgb(255, 182, 74, 17);       // #b64a11
      core = Color.FromArgb(238, 112, 42, 8);        // darker rust hairline
      captionColor = Color.FromArgb(255, 92, 36, 7); // readable on paper
      halo = Color.FromArgb(90, 255, 250, 242);      // soft cream shadow
    } else {
      // Dark desktop: the lighter accent and warm cream from Sir Code's dark theme.
      glow = Color.FromArgb(255, 237, 162, 108);     // #eda26c
      core = Color.FromArgb(245, 255, 220, 190);
      captionColor = Color.FromArgb(255, 251, 231, 216);
      halo = Color.FromArgb(110, 32, 30, 26);        // soft graphite shadow
    }

    // Pass 1: glow + core line per monitor (clipped to that monitor).
    using (var g = Graphics.FromImage(bmp)) {
      g.SmoothingMode = SmoothingMode.AntiAlias;
      g.CompositingQuality = CompositingQuality.HighQuality;
      foreach (var mon in monitors) {
        var local = new Rectangle(mon.X - ox, mon.Y - oy, mon.Width, mon.Height);
        var state = g.Save();
        g.SetClip(local);
        var rect = new RectangleF(local.X + 8, local.Y + 8, local.Width - 16, local.Height - 16);
        var path = RoundedRect(rect, 30f);
        int steps = 84;
        for (int i = 0; i < steps; i++) {
          double t = i / (double)(steps - 1);
          float width = 3f + (float)(t * 62f);
          int alpha = (int)Math.Round(185 * Math.Pow(1 - t, 2.4));
          if (alpha <= 0) continue;
          using (var pen = new Pen(Color.FromArgb(alpha, glow.R, glow.G, glow.B), width)) {
            pen.LineJoin = LineJoin.Round;
            g.DrawPath(pen, path);
          }
        }
        using (var pen = new Pen(Color.FromArgb(205, core.R, core.G, core.B), 2.4f)) {
          pen.LineJoin = LineJoin.Round;
          g.DrawPath(pen, path);
        }
        g.Restore(state);
      }
    }

    // Pass 2: soft carve-out per monitor (needs LockBits, so no Graphics alive).
    var captions = new List<object[]>();
    if (!string.IsNullOrEmpty(caption)) {
      using (var measure = Graphics.FromImage(bmp)) {
        using (var font = new Font("Segoe UI", 15f, FontStyle.Regular, GraphicsUnit.Point)) {
          foreach (var mon in monitors) {
            var local = new Rectangle(mon.X - ox, mon.Y - oy, mon.Width, mon.Height);
            var size = measure.MeasureString(caption, font);
            float cx = local.X + local.Width / 2f;
            float cy = local.Y + 34f;
            SoftEraseEllipse(bmp, cx, cy, size.Width / 2f + 120f, 92f);
            captions.Add(new object[] { cx, cy, size.Width, size.Height });
          }
        }
      }
    }

    // Pass 3: captions (text + soft halo) on every monitor.
    if (captions.Count > 0) {
      using (var g = Graphics.FromImage(bmp)) {
        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
        using (var font = new Font("Segoe UI", 15f, FontStyle.Regular, GraphicsUnit.Point)) {
          foreach (var c in captions) {
            float cx = (float)c[0], cy = (float)c[1], sw = (float)c[2], sh = (float)c[3];
            float tx = cx - sw / 2f;
            float ty = cy - sh / 2f;
            using (var haloBrush = new SolidBrush(halo))
              g.DrawString(caption, font, haloBrush, tx + 1.2f, ty + 1.4f);
            using (var text = new SolidBrush(captionColor))
              g.DrawString(caption, font, text, tx, ty);
          }
        }
      }
    }
    return bmp;
  }

  /** Fullscreen, click-through glow border window. */
  public class GlowBorder : Form {
    const int WS_EX_LAYERED = 0x80000, WS_EX_TRANSPARENT = 0x20, WS_EX_NOACTIVATE = 0x8000000, WS_EX_TOOLWINDOW = 0x80;
    Bitmap bitmap;
    IntPtr memDc = IntPtr.Zero, hBitmap = IntPtr.Zero, oldObj = IntPtr.Zero;
    string caption;
    bool lightBackdrop = true;
    int lastAlpha = 0;

    public GlowBorder(string text, Rectangle mon) {
      caption = text;
      monitor = mon;
      lightBackdrop = AgentCursor.IsLightBackdrop(mon);
      FormBorderStyle = FormBorderStyle.None;
      ShowInTaskbar = false;
      TopMost = true;
      StartPosition = FormStartPosition.Manual;
      Bounds = mon;
      Build();
    }

    Rectangle monitor;
    public Rectangle Monitor { get { return monitor; } }

    public void Rebuild() {
      Build();
    }

    void Build() {
      Bounds = monitor;
      var previous = bitmap;
      bitmap = MakeBorderBitmap(monitor.Width, monitor.Height, caption, new Rectangle[] { new Rectangle(0, 0, monitor.Width, monitor.Height) }, 0, 0, lightBackdrop);
      if (memDc != IntPtr.Zero) {
        CN.SelectObject(memDc, oldObj);
        CN.DeleteObject(hBitmap);
        CN.DeleteDC(memDc);
      }
      memDc = CN.CreateCompatibleDC(IntPtr.Zero);
      hBitmap = bitmap.GetHbitmap(Color.FromArgb(0));
      oldObj = CN.SelectObject(memDc, hBitmap);
      try { if (previous != null) previous.Dispose(); } catch { }
      if (IsHandleCreated) SetAlpha((byte)Math.Max(0, Math.Min(255, lastAlpha)));
    }

    public void SetCaption(string text) {
      if (string.IsNullOrEmpty(text) || text == caption) return;
      caption = text;
      Build();
    }

    public void SavePreview(string file) {
      bitmap.Save(file, ImageFormat.Png);
    }

    /** Re-sample the backdrop; rebuild only when the frame must switch between dark and light. */
    public void RefreshTheme() {
      bool light = AgentCursor.IsLightBackdrop(monitor);
      if (light == lightBackdrop && bitmap != null) return;
      lightBackdrop = light;
      Build();
    }

    public string Info() {
      return string.Format("mon={0},{1} {2}x{3} bitmap={4}x{5} win={6}x{7} theme={8}", monitor.X, monitor.Y, monitor.Width, monitor.Height, bitmap.Width, bitmap.Height, Bounds.Width, Bounds.Height, lightBackdrop ? "dark-frame" : "light-frame");
    }

    /** Keep the frame above other topmost windows. */
    public void AssertTop() {
      try { CN.SetWindowPos(Handle, (IntPtr)(-1), 0, 0, 0, 0, 0x0002 | 0x0001 | 0x0010); } catch { }
    }

    bool excluded = true;
    public void SetCaptureExclusion(bool on) {
      excluded = on;
      try { CN.SetWindowDisplayAffinity(Handle, on ? 0x00000011u : 0u); } catch { }
    }
    public bool IsCaptureExcluded() { return excluded; }

    protected override CreateParams CreateParams {
      get {
        var cp = base.CreateParams;
        cp.ExStyle |= WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
        return cp;
      }
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override void OnPaintBackground(PaintEventArgs e) { }

    public void SetAlpha(byte alpha) {
      lastAlpha = alpha;
      if (memDc == IntPtr.Zero || !IsHandleCreated) return;
      var dst = new CN.POINT(Bounds.X, Bounds.Y);
      var size = new Size(bitmap.Width, bitmap.Height);
      var src = new CN.POINT(0, 0);
      var blend = new CN.BLENDFUNCTION();
      blend.BlendOp = 0;
      blend.SourceConstantAlpha = alpha;
      blend.AlphaFormat = 1;
      IntPtr screenDc = CN.GetDC(IntPtr.Zero);
      CN.UpdateLayeredWindow(Handle, screenDc, ref dst, ref size, memDc, ref src, 0, ref blend, 2);
      CN.ReleaseDC(IntPtr.Zero, screenDc);
    }

    protected override void OnHandleCreated(EventArgs e) {
      base.OnHandleCreated(e);
      // Visible on screen, but excluded from any screen capture (BitBlt / WGC),
      // so the agent's screenshots never show the border or its caption.
      try { CN.SetWindowDisplayAffinity(Handle, 0x00000011); } catch { } // WDA_EXCLUDEFROMCAPTURE
    }

    protected override void OnHandleDestroyed(EventArgs e) {
      if (memDc != IntPtr.Zero) {
        CN.SelectObject(memDc, oldObj);
        CN.DeleteObject(hBitmap);
        CN.DeleteDC(memDc);
        memDc = IntPtr.Zero;
      }
      base.OnHandleDestroyed(e);
    }
  }

  public static void Run(int port, string pluginDir) {
    // Per-thread per-monitor DPI awareness: the process host (powershell.exe) may
    // pin the process context, but the thread context still applies to our windows.
    // Without it Windows scales overlay content on monitors whose DPI differs.
    try { CN.SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch { }   // PER_MONITOR_AWARE_V2
    try { CN.SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
    try { CN.SetProcessDPIAware(); } catch { }   // last-resort fallback
    Application.EnableVisualStyles();
    var cursor = new AgentCursor(pluginDir);
    cursor.StartServer(port);
    cursor.ShowBorder();
    Application.Run(cursor);
  }
}
"@

# Compile once, then reuse the cached assembly (UIA + WinForms compilation is slow).
$cacheDir = Join-Path $env:TEMP "sircode\computer-use"
New-Item -ItemType Directory -Force -Path $cacheDir | Out-Null
$dll = Join-Path $cacheDir "AgentCursor.dll"
$hashFile = "$dll.hash"
$srcHash = (Get-FileHash -Algorithm SHA256 -Path $PSCommandPath).Hash
$useCache = (Test-Path $dll) -and (Test-Path $hashFile) -and ((Get-Content $hashFile -Raw).Trim() -eq $srcHash)
if (-not $useCache) {
  Remove-Item $dll -Force -ErrorAction SilentlyContinue
  Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes, WindowsBase -TypeDefinition $code -OutputAssembly $dll
  Set-Content -Path $hashFile -Value $srcHash -Encoding ascii
}
Add-Type -Path $dll

[AgentCursor]::Run($Port, $PSScriptRoot)
