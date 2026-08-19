param(
  [string]$Mode = 'desktop',
  [int]$Monitor = 0,
  [string]$Out = '',
  [int]$OverlayTimeoutSeconds = 45
)

# Every failure is fatal and reported. The first version of this let a
# non-terminating CopyFromScreen error through and still printed ok:true — a
# capture that reports success and hands back an unwritten file is worse than
# one that fails, because the panel attaches it and the model describes nothing.
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AidaWin {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr hwnd, System.Text.StringBuilder text, int count);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out RECT rect, int size);
  [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(int flags, bool inherit, int access);
  [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr handle);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
'@

# Physical pixels rather than scaled ones, so text in a capture stays readable.
# Called before any GDI or WinForms work, which is the only point at which it
# has an effect.
[void][AidaWin]::SetProcessDPIAware()
Add-Type -AssemblyName System.Windows.Forms, System.Drawing

function Fail([string]$code, [string]$detail) {
  [Console]::Out.Write((@{ ok = $false; error = $code; detail = $detail } | ConvertTo-Json -Compress))
  exit 0
}

<#
  Is there a screen to photograph at all?

  A locked workstation and a disconnected remote session both fail deep inside
  GDI with `CopyFromScreen ... "The handle is invalid."` — which says nothing
  about the cause and reads like a bug in AIDA. It is neither: there is simply
  no desktop to look at, and the fix is to unlock, not to retry.

  `OpenInputDesktop` is the honest test. It is what actually differs, it costs
  nothing, and it fails for the same reason the capture would.
#>
function Test-ScreenAvailable {
  $desk = [AidaWin]::OpenInputDesktop(0, $false, 0x0001)
  if ($desk -eq [IntPtr]::Zero) { return $false }
  [void][AidaWin]::CloseDesktop($desk)
  return $true
}

function Get-Title([IntPtr]$handle) {
  $text = New-Object System.Text.StringBuilder 512
  [void][AidaWin]::GetWindowTextW($handle, $text, 512)
  return $text.ToString()
}

<#
  The rectangle to photograph, and what to call it afterwards.

  `window` uses DWMWA_EXTENDED_FRAME_BOUNDS rather than GetWindowRect: Windows
  10 and 11 draw an invisible resize border outside the visible frame, so
  GetWindowRect is several pixels larger on every side and puts a rim of
  whatever is behind the window into the picture.
#>
function Get-Target {
  if ($Mode -eq 'monitors') {
    # Not a capture: the panel needs to know what there is to choose from, and
    # asking the same script keeps one definition of what a display is.
    $all = [System.Windows.Forms.Screen]::AllScreens
    $list = @()
    for ($i = 0; $i -lt $all.Count; $i++) {
      $b = $all[$i].Bounds
      $list += @{ index = $i; width = $b.Width; height = $b.Height; x = $b.X; y = $b.Y; primary = $all[$i].Primary }
    }
    [Console]::Out.Write((@{ ok = $true; monitors = $list } | ConvertTo-Json -Compress -Depth 4))
    exit 0
  }
  if ($Mode -eq 'desktop') {
    return @{ bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen; label = 'desktop' }
  }
  if ($Mode -eq 'monitor') {
    $all = [System.Windows.Forms.Screen]::AllScreens
    if ($Monitor -lt 0 -or $Monitor -ge $all.Count) { Fail 'no_monitor' "There is no monitor $Monitor." }
    return @{ bounds = $all[$Monitor].Bounds; label = "display $($Monitor + 1)" }
  }
  if ($Mode -eq 'window') {
    $handle = [AidaWin]::GetForegroundWindow()
    if ($handle -eq [IntPtr]::Zero) { Fail 'no_window' 'Nothing has the foreground right now.' }
    $rect = New-Object AidaWin+RECT
    if ([AidaWin]::DwmGetWindowAttribute($handle, 9, [ref]$rect, 16) -ne 0) {
      [void][AidaWin]::GetWindowRect($handle, [ref]$rect)
    }
    $title = Get-Title $handle
    return @{
      bounds = New-Object System.Drawing.Rectangle $rect.Left, $rect.Top, ($rect.Right - $rect.Left), ($rect.Bottom - $rect.Top)
      label = if ($title) { $title } else { 'window' }
    }
  }
  if ($Mode -eq 'region') { return Get-Region }
  Fail 'bad_mode' "Unknown mode $Mode."
}

<#
  A crosshair over every monitor, and the box the user drags on it.

  The overlay is hidden before the capture and the screen given a moment to
  repaint — otherwise its own tint is in the picture, which is both wrong and
  the kind of wrong nobody notices until they wonder why a screenshot looks
  washed out.

  Escape and a click-without-drag both cancel, the same two answers the
  browser's drag accepts.
#>
function Get-Region {
  $virtual = [System.Windows.Forms.SystemInformation]::VirtualScreen

  $form = New-Object System.Windows.Forms.Form
  $form.FormBorderStyle = 'None'
  $form.StartPosition = 'Manual'
  $form.Bounds = $virtual
  $form.TopMost = $true
  $form.ShowInTaskbar = $false
  $form.BackColor = [System.Drawing.Color]::Black
  $form.Opacity = 0.30
  $form.Cursor = [System.Windows.Forms.Cursors]::Cross
  $form.KeyPreview = $true

  $band = New-Object System.Windows.Forms.Panel
  $band.BackColor = [System.Drawing.Color]::FromArgb(240, 164, 90)
  $band.Visible = $false
  $form.Controls.Add($band)

  $state = [pscustomobject]@{ From = $null; Rect = $null; Cancelled = $null }

  $form.Add_MouseDown({
    $state.From = New-Object System.Drawing.Point $_.X, $_.Y
    $band.Location = $state.From
    $band.Size = New-Object System.Drawing.Size 0, 0
    $band.Visible = $true
  })
  $form.Add_MouseMove({
    if ($null -eq $state.From) { return }
    $band.Location = New-Object System.Drawing.Point ([Math]::Min($state.From.X, $_.X)), ([Math]::Min($state.From.Y, $_.Y))
    $band.Size = New-Object System.Drawing.Size ([Math]::Abs($state.From.X - $_.X)), ([Math]::Abs($state.From.Y - $_.Y))
  })
  $form.Add_MouseUp({
    if ($null -eq $state.From) { return }
    $w = [Math]::Abs($state.From.X - $_.X)
    $h = [Math]::Abs($state.From.Y - $_.Y)
    # A click rather than a drag is "none of it", the same answer Escape gives.
    if ($w -lt 8 -or $h -lt 8) { $state.Cancelled = 'too_small' }
    else {
      $state.Rect = New-Object System.Drawing.Rectangle `
        ($virtual.X + [Math]::Min($state.From.X, $_.X)), ($virtual.Y + [Math]::Min($state.From.Y, $_.Y)), $w, $h
    }
    $form.Close()
  })
  $form.Add_KeyDown({
    if ($_.KeyCode -eq [System.Windows.Forms.Keys]::Escape) { $state.Cancelled = 'escape'; $form.Close() }
  })

  # Nobody is coming: an overlay left on somebody's screen because the panel
  # was closed mid-drag is worse than a cancelled capture.
  $timer = New-Object System.Windows.Forms.Timer
  $timer.Interval = [Math]::Max(1, $OverlayTimeoutSeconds) * 1000
  $timer.Add_Tick({ $state.Cancelled = 'timeout'; $timer.Stop(); $form.Close() })
  $timer.Start()

  [void]$form.ShowDialog()
  $timer.Stop()
  $timer.Dispose()
  $form.Dispose()

  if ($state.Cancelled) { return @{ cancelled = $state.Cancelled } }
  if ($null -eq $state.Rect) { return @{ cancelled = 'closed' } }
  # The overlay is gone, but the windows under it have not necessarily
  # repainted yet.
  Start-Sleep -Milliseconds 250
  return @{ bounds = $state.Rect; label = 'region' }
}

try {
  if ($Mode -ne 'monitors' -and -not (Test-ScreenAvailable)) {
    Fail 'screen_locked' 'The screen is locked, or this session is disconnected, so there is nothing on it to photograph.'
  }
  $target = Get-Target
  if ($target.cancelled) {
    [Console]::Out.Write((@{ ok = $true; cancelled = $target.cancelled } | ConvertTo-Json -Compress))
    exit 0
  }

  $bounds = $target.bounds
  if ($bounds.Width -lt 1 -or $bounds.Height -lt 1) { Fail 'empty_bounds' 'That area has no size.' }

  $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  try {
    $graphics.CopyFromScreen($bounds.X, $bounds.Y, 0, 0, $bitmap.Size)
    $bitmap.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $graphics.Dispose()
    $bitmap.Dispose()
  }

  [Console]::Out.Write((@{
    ok = $true
    width = $bounds.Width
    height = $bounds.Height
    label = $target.label
    path = $Out
  } | ConvertTo-Json -Compress))
} catch {
  Fail 'capture_failed' $_.Exception.Message
}
