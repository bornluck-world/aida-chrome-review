@echo off
rem Start AIDA's main browser (CDP 19222) without touching PowerShell's
rem execution policy.
rem
rem A fresh Windows install refuses to run an unsigned .ps1 at all, and the
rem usual answer -- telling someone to change their machine's execution policy
rem -- is a bad first instruction for a tool that runs local commands. Double
rem clicking this works instead, and -ExecutionPolicy Bypass applies to this one
rem process only.
rem
rem `pause` on failure is the point of the file: launched from Explorer the
rem window closes the instant it exits, so an error would flash past unread.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-aida-19222.ps1" %*
if errorlevel 1 (
  echo.
  echo AIDA did not start. The error is above.
  pause
)
