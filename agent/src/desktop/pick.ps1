param(
  [string]$StartIn = '',
  [string]$Title = 'Attach files'
)

<#
  The Windows file dialog, for Attach in the panel.

  It exists because a browser cannot answer the question being asked. An
  `<input type="file">` hands back a `File` with a *name* and no directory —
  deliberately, and the File System Access API is no different — while what
  gets attached here is a **path** the model reads with Get-Content. So the
  picker has to be opened by the side of AIDA that lives on the machine, and
  that is this process.

  **A single-threaded apartment or nothing.** A WinForms dialog on an MTA
  thread is unsupported: it hangs, which from the panel is indistinguishable
  from somebody leaving the dialog open, and no timeout can tell those apart.
  `powershell.exe` is STA already and `pwsh` takes `-STA` (and defaults to it
  since 7.x), so the runner passes the switch and this file only has to notice
  when it did not take — a named failure instead of a hang.

  No P/Invoke, for the reason `capture.ps1` sets out at length: PowerShell with
  `DllImport` in it is the shape antivirus signatures are written for, and a
  script that will not parse fails in a way the panel cannot explain. Nothing
  here needs it.

  One line of JSON on stdout, as `capture.ps1` answers. A dismissed dialog is
  `ok:true` with no paths — pressing Escape is an answer, not a failure.
#>

$ErrorActionPreference = 'Stop'

function Write-Answer($value) {
  [Console]::Out.Write(($value | ConvertTo-Json -Compress -Depth 4))
  exit 0
}

if ([System.Threading.Thread]::CurrentThread.GetApartmentState() -ne [System.Threading.ApartmentState]::STA) {
  Write-Answer @{
    ok = $false
    error = 'picker_no_sta'
    detail = 'This PowerShell is running multi-threaded, and a file dialog needs a single-threaded apartment.'
  }
}

Add-Type -AssemblyName System.Windows.Forms, System.Drawing

$dialog = New-Object System.Windows.Forms.OpenFileDialog
$dialog.Title = $Title
$dialog.Multiselect = $true
# The dialog is the check: a path it returns existed a moment ago. The route
# still stats each one, because "a moment ago" is not "now".
$dialog.CheckFileExists = $true
# A shortcut resolves to what it points at. Attaching the .lnk would attach a
# few hundred bytes of link, and the model would read that instead of the file.
$dialog.DereferenceLinks = $true
$dialog.Filter = 'All files (*.*)|*.*'

# Gone if it was deleted or was on a drive that is no longer mounted, in which
# case Windows picks its own starting point rather than failing.
if ($StartIn -and (Test-Path -LiteralPath $StartIn -PathType Container)) {
  $dialog.InitialDirectory = $StartIn
}

<#
  Something for the dialog to be in front of.

  The agent is not the foreground process — Chrome is — and Windows will not
  let a background process steal the foreground. An unowned dialog therefore
  opens *behind* the browser, blinking in the taskbar, having been asked for by
  a button in the browser. So it is given an owner: a one-pixel, fully
  transparent, topmost window that exists for its z-order and nothing else.
#>
$owner = New-Object System.Windows.Forms.Form
$owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
$owner.ShowInTaskbar = $false
$owner.TopMost = $true
$owner.Opacity = 0
$owner.Size = New-Object System.Drawing.Size(1, 1)

try {
  $owner.Show()
  [void]$owner.Activate()
  $result = $dialog.ShowDialog($owner)
} catch {
  Write-Answer @{ ok = $false; error = 'picker_failed'; detail = $_.Exception.Message }
} finally {
  $owner.Close()
  $owner.Dispose()
}

if ($result -ne [System.Windows.Forms.DialogResult]::OK) {
  Write-Answer @{ ok = $true; cancelled = 'dismissed' }
}

# `@()` so one file and four files are the same shape. ConvertTo-Json unwraps a
# one-element array into a scalar anyway, which the runner puts back — the
# classic way this breaks on the commonest case.
Write-Answer @{ ok = $true; paths = @($dialog.FileNames) }
