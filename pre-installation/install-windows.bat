@echo off
rem Install AIDA's prerequisites on Windows, without touching PowerShell's
rem execution policy.
rem
rem A fresh Windows install refuses to run an unsigned .ps1 at all, and this is
rem the script a fresh Windows install is for -- so the machine least able to
rem run it is exactly the machine it is written for. Double clicking this works
rem instead, and -ExecutionPolicy Bypass applies to this one process only.
rem
rem `powershell`, not `pwsh`: PowerShell 7 is one of the things a bare machine
rem has not got, and the script is written to run on the 5.1 that ships with
rem Windows.
rem
rem **Deliberately not elevated.** Running the whole thing as administrator
rem would buy one UAC prompt instead of a few, and would install VS Code and
rem the Codex extension into the administrator's profile rather than yours --
rem so the editor you then open would not have the extension. winget asks for
rem consent itself, per package, for the ones that install for all users.
rem
rem Arguments are passed through, so `install-windows.bat -DryRun` works.
rem
rem `pause` always, not only on failure: launched from Explorer the window
rem closes the instant it exits, and the last thing this prints is the list of
rem what you now have and the reminder to open a new terminal. That is the part
rem worth reading, and it is only printed on success.
rem The exit code is kept and handed back at the end. `pause` succeeds, so
rem ending on it would report success for a run that failed -- fine for a double
rem click, a lie to anything that calls this from a script.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-windows.ps1" %*
set "AIDA_RC=%ERRORLEVEL%"
if not "%AIDA_RC%"=="0" (
  echo.
  echo Setup did not finish. The error is above.
)
echo.
pause
exit /b %AIDA_RC%
