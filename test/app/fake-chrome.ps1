# Stands in for Chrome in window tests: a window titled as Chrome titles shellBay's start page, never seen (fully see-through).
# It writes the token as the extension would report it, writes where it is and who owns it, and takes commands from a file.
param([Parameter(ValueFromRemainingArguments = $true)][string[]]$rest)
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class W {
  [StructLayout(LayoutKind.Sequential)] public struct R { public int L, T, Ri, B; }
  [StructLayout(LayoutKind.Sequential)] public struct P { public int X, Y; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out R r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref P p);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint c);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int hh, uint f);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern IntPtr SetWindowLongPtr(IntPtr h, int i, IntPtr v);
  [DllImport("user32.dll")] public static extern bool SetLayeredWindowAttributes(IntPtr h, uint key, byte alpha, uint flags);
  [DllImport("user32.dll")] public static extern bool GetLayeredWindowAttributes(IntPtr h, out uint key, out byte alpha, out uint flags);
  public static int Alpha(IntPtr h) { uint k, f; byte a; if (((long)GetWindowLongPtr(h, -20) & 0x80000) == 0 || !GetLayeredWindowAttributes(h, out k, out a, out f)) return 255; return a; }
  // never seen and never in the way, whatever shows or hides it: fully see-through, clicks pass through, not in Alt+Tab
  public static void Unseen(IntPtr h) {
    long ex = (long)GetWindowLongPtr(h, -20), want = ex | 0x80000 | 0x20 | 0x80;
    if (want != ex) SetWindowLongPtr(h, -20, (IntPtr)want);
    SetLayeredWindowAttributes(h, 0, 0, 2);
  }
}
"@
[void][W]::SetProcessDpiAwarenessContext([IntPtr]-4) # positions in real pixels, as shellBay gives them
$home_ = $env:SHELLBAY_HOME
$url = ($rest | Where-Object { $_ -like 'chrome-extension://*' } | Select-Object -First 1)
$token = if ($url) { $url.Split('#')[-1] } else { 'none' }
$f = New-Object System.Windows.Forms.Form
$f.Text = "shellBay $token - Google Chrome"
$f.Opacity = 0; $f.ShowInTaskbar = $false; $f.StartPosition = 'Manual'; $f.Location = New-Object System.Drawing.Point(200, 200); $f.Size = New-Object System.Drawing.Size(700, 500)
$out = Join-Path $home_ 'pretend-chrome'
$t = New-Object System.Windows.Forms.Timer; $t.Interval = 100
$f.Add_HandleCreated({ [W]::Unseen($f.Handle) })
$f.Add_VisibleChanged({ [W]::Unseen($f.Handle) })
$t.Add_Tick({
  $h = $f.Handle; [W]::Unseen($h); $r = New-Object W+R; [void][W]::GetWindowRect($h, [ref]$r)
  $o = [W]::GetWindow($h, 4); $p = New-Object W+P; $c = New-Object W+R
  if ($o -ne [IntPtr]::Zero) { [void][W]::ClientToScreen($o, [ref]$p); [void][W]::GetClientRect($o, [ref]$c) }
  $state = @{ x = $r.L; y = $r.T; w = $r.Ri - $r.L; h = $r.B - $r.T; owner = [int64]$o; visible = [W]::IsWindowVisible($h); maximized = [W]::IsZoomed($h); ownerX = $p.X; ownerY = $p.Y; ownerW = $c.Ri; ownerH = $c.B; hwnd = [int64]$h; alpha = [W]::Alpha($h) }
  ($state | ConvertTo-Json -Compress) | Set-Content -Path "$out.json" -Encoding ascii
  $cmd = "$out.cmd"
  if (Test-Path $cmd) {
    $do = (Get-Content $cmd -Raw).Trim(); Remove-Item $cmd
    if ($do -eq 'move-owner' -and $o -ne [IntPtr]::Zero) { $or = New-Object W+R; [void][W]::GetWindowRect($o, [ref]$or); [void][W]::SetWindowPos($o, [IntPtr]::Zero, $or.L + 100, $or.T + 60, 0, 0, 0x15) }
    if ($do -eq 'maximize') { [void][W]::ShowWindow($h, 3); [W]::Unseen($h) } # as a double-click on its title bar does
    if ($do -eq 'close') { $f.Close() }
  }
})
# a test can have it open maximised, as Chrome does when its last window was
if (Test-Path (Join-Path $home_ 'pretend-chrome-maximized')) { $f.WindowState = 'Maximized' }
if (Test-Path (Join-Path $home_ 'pretend-chrome-minimized')) { $f.WindowState = 'Minimized' }
# Chrome won't be narrower than about 500 pixels at 100%: a test gives the least width in real pixels
$least = Join-Path $home_ 'pretend-chrome-least'; if (Test-Path $least) { $f.MinimumSize = New-Object System.Drawing.Size([int](Get-Content $least -Raw).Trim(), 100) }
$f.Add_Shown({ if ($url) { Set-Content -Path (Join-Path $home_ 'pretend-chrome-token') -Value $token -Encoding ascii }; $t.Start() })
[System.Windows.Forms.Application]::Run($f)
