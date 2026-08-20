@echo off
rem Stop the AIDA agent without touching PowerShell's execution policy.
rem
rem The counterpart to start-aida-19222.bat, and it exists for the same reason:
rem a fresh Windows install refuses to run an unsigned .ps1 at all, and telling
rem someone to change their machine's execution policy is a poor instruction
rem from a tool whose whole purpose is running local commands. -ExecutionPolicy
rem Bypass applies to this one process only.
rem
rem Chrome is deliberately left running. The AIDA browsers hold your tabs and
rem signed-in sessions, and "stop the agent" is not consent to close them --
rem close them yourself when you want them gone.
rem
rem Arguments pass straight through, so -AgentPort and -Force still work:
rem   stop-aida.bat -Force
rem   stop-aida.bat -AgentPort 8788
rem
rem `pause` on failure is the point of the file: launched from Explorer the
rem window closes the instant it exits, so an error would flash past unread.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0stop-aida.ps1" %*
if errorlevel 1 (
  echo.
  echo AIDA was not stopped. The reason is above.
  pause
)
