@echo off
rem Start AIDA's second browser (CDP 19223) without touching PowerShell's
rem execution policy. See start-aida-19222.bat for why this file exists.
rem
rem You only need this one for a relay -- two models talking to each other --
rem or to keep automation off your everyday browser. One browser is enough for
rem Flow.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-aida-19223.ps1" %*
if errorlevel 1 (
  echo.
  echo AIDA did not start. The error is above.
  pause
)
