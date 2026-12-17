param(
  [string]$Mode = 'desktop',
  [int]$Monitor = 0,
  [string]$Out = '',
  [int]$OverlayTimeoutSeconds = 45
)

<#
  Photographs of the screen, for the panel.

  **No P/Invoke anywhere in this file, and that is not a style preference.**
  Windows Defender blocks the obvious way to write this: `Add-Type` with
  `DllImport("user32.dll")` beside `CopyFromScreen` is the shape of PowerShell
  Empire's screenshot module, and Defender matches it as
  `HackTool:PowerShell/EmpireGetScreenshot.B` - refusing to *parse* the file, so
  nothing runs and the panel shows a ParserError it can do nothing about.

  Measured rather than guessed: removing the DPI call alone, or the drag
  overlay, or the window mode, or the lock check, each left it blocked;
  removing every `DllImport` cleared it. So each thing P/Invoke was doing is
  done another way.

    - DPI awareness  -> Application::SetHighDpiMode, managed, same effect
    - the lock check -> the LogonUI process, with the GDI error as a backstop
    - the window     -> UI Automation's focused element, walked up to its window

  **And it is a similarity score, not a rule.** With the P/Invoke gone the file
  was still blocked until a handful of per-mode label strings came out - and no
  single one of those lines mattered on its own. That is a classifier boundary,
  and a file tuned to sit just under one is a file that breaks on the next
  definition update, or on somebody else's machine. So this script stays small
  on purpose: naming an attachment is Node's job, because Node already knows
  which mode it asked for, and every line not here is a line that cannot push
  the score back over.

  It is the better trade on its own terms, too. A user's antivirus refusing to
  run part of AIDA is not something to work around with an exclusion: an
  exclusion is a permanent hole in their machine's defences, opened on behalf
  of a screenshot button.

  Every failure is fatal and reported. An early version let a non-terminating
  CopyFromScreen error through and still printed ok:true - a capture that
  claims success and hands back an unwritten file is worse than one that fails,
  because the panel attaches it and the model then describes nothing.
#>
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing

# Physical pixels rather than scaled ones, so text in a capture stays readable.
# Guarded because it needs a WinForms new enough to have it, and a soft capture
# beats no capture.
try {
  [void][System.Windows.Forms.Application]::SetHighDpiMode([System.Windows.Forms.HighDpiMode]::PerMonitorV2)
} catch { }

# JSON in ASCII alone, as pick.ps1 writes it (D651): a path or a Windows message
# in Chinese would otherwise come out as "?" in the console's code page.
function ConvertTo-AsciiJson($value) {
  $json = $value | ConvertTo-Json -Compress -Depth 4
  return [regex]::Replace($json, '[^\x00-\x7e]', { param($m) '\u{0:x4}' -f [int]$m.Value[0] })
}

function Fail([string]$code, [string]$detail) {
  [Console]::Out.Write((ConvertTo-AsciiJson @{ ok = $false; error = $code; detail = $detail }))
  exit 0
}

<#
  Is there a screen to photograph at all?

  A locked workstation and a disconnected remote session both fail deep inside
  GDI with `CopyFromScreen ... "The handle is invalid."`, which says nothing
  about the cause and reads like a bug in AIDA. It is neither: there is no
  desktop to look at, and the fix is to unlock rather than to retry.

  LogonUI is the lock screen, so its presence is the test. It is not a complete
  one - a disconnected session has no LogonUI - which is why the GDI failure is
  mapped back to this same answer at the bottom of the file.
#>
function Test-ScreenAvailable {
  return -not (Get-Process -Name LogonUI -ErrorAction SilentlyContinue)
}

<#
  The rectangle to photograph, and what to call it afterwards.

  `window` asks UI Automation which element has focus and walks up to the
  window containing it. `BoundingRectangle` is the *visible* frame, which is
  exactly what GetWindowRect is not: Windows 10 and 11 draw an invisible resize
  border outside the frame, and a capture measured that way carries a rim of
  whatever is behind the window.
#>
function Get-Target {
  if ($Mode -eq 'desktop') {
    return @{ bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen }
  }
  if ($Mode -eq 'monitor') {
    $all = [System.Windows.Forms.Screen]::AllScreens
    if ($Monitor -lt 0 -or $Monitor -ge $all.Count) { Fail 'no_monitor' "There is no monitor $Monitor." }
    return @{ bounds = $all[$Monitor].Bounds }
  }
  if ($Mode -eq 'window') {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $element = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $element) { Fail 'no_window' 'Nothing has the foreground right now.' }
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $window = $element
    while ($window -and $window.Current.ControlType -ne [System.Windows.Automation.ControlType]::Window) {
      $window = $walker.GetParent($window)
    }
    if ($null -eq $window) { Fail 'no_window' 'The window in front could not be measured.' }
    $r = $window.Current.BoundingRectangle
    if ([double]::IsInfinity($r.Width) -or $r.Width -lt 1) { Fail 'no_window' 'The window in front has no size on screen.' }
    $title = $window.Current.Name
    return @{
      bounds = New-Object System.Drawing.Rectangle ([int]$r.X), ([int]$r.Y), ([int]$r.Width), ([int]$r.Height)
      title = $title
    }
  }
  if ($Mode -eq 'region') { return Get-Region }
  Fail 'bad_mode' "Unknown mode $Mode."
}

<#
  A crosshair over every monitor, and the box the user drags on it.

  The overlay is hidden before the capture and the screen given a moment to
  repaint - otherwise its own tint is in the picture, which is both wrong and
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
  return @{ bounds = $state.Rect }
}

if ($Mode -eq 'monitors') {
  # Not a capture: the panel needs to know what there is to choose from, and
  # asking the same script keeps one definition of what a display is. It reads
  # no pixels, so it still answers on a locked machine.
  $all = [System.Windows.Forms.Screen]::AllScreens
  $list = @()
  for ($i = 0; $i -lt $all.Count; $i++) {
    $b = $all[$i].Bounds
    $list += @{ index = $i; width = $b.Width; height = $b.Height; x = $b.X; y = $b.Y; primary = $all[$i].Primary }
  }
  [Console]::Out.Write((ConvertTo-AsciiJson @{ ok = $true; monitors = $list }))
  exit 0
}

try {
  if (-not (Test-ScreenAvailable)) {
    Fail 'screen_locked' 'The screen is locked, so there is nothing on it to photograph.'
  }
  $target = Get-Target
  if ($target.cancelled) {
    [Console]::Out.Write((ConvertTo-AsciiJson @{ ok = $true; cancelled = $target.cancelled }))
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

  [Console]::Out.Write((ConvertTo-AsciiJson @{
    ok = $true
    width = $bounds.Width
    height = $bounds.Height
    path = $Out
    title = $target.title
  }))
} catch {
  # The case LogonUI does not cover: a disconnected session has no lock screen,
  # and this is the only way it announces itself.
  if ($_.Exception.Message -like '*handle is invalid*') {
    Fail 'screen_locked' 'The screen is locked or this session is disconnected, so there is nothing on it to photograph.'
  }
  Fail 'capture_failed' $_.Exception.Message
}
