-- The macOS file dialog itself. Driven by pick.sh, which is what pick.js runs.
--
-- Its own file rather than a heredoc inside that one: bash 3.2 — which is what
-- macOS ships at /bin/bash, and what capture.sh is written against — cannot
-- parse a here-document inside `$( )`, so the script that needs to be captured
-- has to live somewhere else. It reads better for it, and nothing here is
-- escaped twice.
--
-- Answers with one line of JSON, the same contract pick.ps1 follows: a
-- dismissed dialog is `ok:true` with a reason, never a failure.
--
-- **Two ways in, one dialog.** pick.sh first compiles this file into a small
-- app, "AIDA Files", and launches it with `open`: an app started that way is
-- brought to the front by LaunchServices, and the panel it puts up is its own,
-- so it is in front every time and no permission is asked for. The arguments
-- then come in the environment (an applet's run handler gets no argv) and the
-- answer goes to a file, since an app has no stdout to read. Run by
-- `osascript` instead — the fallback when the app cannot be built or launched
-- — it takes argv and returns the line, as it always did.

-- JSON, built here rather than in bash.
--
-- The alternative is printing the paths on separate lines and splitting them,
-- which quietly loses on the one input that matters: a macOS filename may
-- contain a newline, and a path is exactly the string that must survive intact.
-- So the answer is assembled where the strings still have their edges.
on esc(s)
  set out to ""
  repeat with ch in characters of s
    set c to contents of ch
    if c is "\"" then
      set out to out & "\\\""
    else if c is "\\" then
      set out to out & "\\\\"
    else if c is (ASCII character 10) then
      set out to out & "\\n"
    else if c is (ASCII character 13) then
      set out to out & "\\r"
    else if c is tab then
      set out to out & "\\t"
    else
      set out to out & c
    end if
  end repeat
  return out
end esc

-- Put the panel up, and put it in front: the osascript route.
--
-- **Whoever dispatches `choose file` owns the panel**, and that decides whether
-- anybody ever sees it. Measured: run by `osascript`, the owner is `osascript`,
-- which the window server registers as a `UIElement` — no Dock icon, never
-- frontmost — so the panel is drawn *behind* whatever the person is looking at,
-- with nothing to click to bring it forward. It is a real dialog nobody can
-- find. Every activation this script can perform was tried and none of them
-- moved it: `tell me to activate`, bare `activate`, either with a delay after.
-- The window belongs to a separate process (`Open and Save Panel Service`), so
-- fronting this one does not front that one.
--
-- Handed to the Finder it is the Finder's panel, and the Finder is an ordinary
-- application that comes to the front. That costs an **Automation permission**,
-- prompted once by macOS.
--
-- So it is tried, not required. A refusal falls through to asking directly,
-- which still works and still opens behind — worse, and much better than
-- nothing. The one thing that must not fall through is a *cancel*: without
-- re-raising it, changing your mind in the Finder's panel would open a second
-- one behind it.
on chooseFiles(thePrompt, startIn)
  try
    -- Through LaunchServices, not through AppleScript's `activate`. Measured:
    -- `activate` inside the tell is *ignored* — a `UIElement` process is not
    -- allowed to take the front — while `open -a` is honoured. Without this the
    -- Finder owns the panel and still never raises it.
    do shell script "open -a Finder"
    delay 0.4
    if startIn is "" then
      tell application "Finder" to set chosen to choose file with prompt thePrompt with multiple selections allowed
    else
      tell application "Finder" to set chosen to choose file with prompt thePrompt default location (POSIX file startIn) with multiple selections allowed
    end if
    return chosen
  on error errText number errNum
    if errNum is -128 then error errText number -128
  end try

  return my chooseHere(thePrompt, startIn)
end chooseFiles

-- Asked by whoever runs this script: the app, or osascript as a last resort.
on chooseHere(thePrompt, startIn)
  if startIn is "" then
    return choose file with prompt thePrompt with multiple selections allowed
  else
    return choose file with prompt thePrompt default location (POSIX file startIn) with multiple selections allowed
  end if
end chooseHere

-- One of pick.sh's settings, as it was sent (D651).
--
-- Through a shell, not `system attribute`: that reads the environment as
-- MacRoman, so a folder with a Chinese name came back as another one, and the
-- dialog could not open there. `do shell script` reads UTF-8.
on envText(varName)
  return do shell script "printf %s \"$" & varName & "\"" without altering line endings
end envText

on run argv
  -- Checked before argv is touched: in the app there is no argv to read, and
  -- reading it fails.
  set answerPath to system attribute "AIDA_PICK_OUT"
  if answerPath is not "" then return my runAsApp(my envText("AIDA_PICK_OUT"))
  return my answerFor(item 1 of argv, item 2 of argv, true)
end run

-- Launched as the "AIDA Files" app by pick.sh.
on runAsApp(answerPath)
  -- Its pid, so pick.sh can close it when the dialog is left open too long:
  -- `open` started it, so it is nobody's child and a tree kill misses it.
  -- `$PPID` of the shell `do shell script` runs is this app.
  do shell script "echo $PPID > " & quoted form of (answerPath & ".pid")
  -- Already in front when `open` launched it; said again in case the person
  -- clicked elsewhere while it was starting.
  activate
  set answer to my answerFor(my envText("AIDA_PICK_TITLE"), my envText("AIDA_PICK_START"), false)
  set f to open for access (POSIX file answerPath) with write permission
  set eof of f to 0
  write answer to f as «class utf8»
  close access f
end runAsApp

-- The dialog, and its answer as one line of JSON. `viaFinder` is for the
-- osascript route only: the app is in front already and asks itself.
on answerFor(thePrompt, startIn, viaFinder)
  try
    if viaFinder then
      set chosen to my chooseFiles(thePrompt, startIn)
    else
      set chosen to my chooseHere(thePrompt, startIn)
    end if
  on error errText number errNum
    -- One clause, and the number is a parameter on it: AppleScript has no
    -- `on error number -128` to catch the cancel separately with.
    --
    -- -128 is `userCanceledErr` — Escape, or the Cancel button. An answer, not
    -- a failure, exactly as a dismissed dialog is on Windows.
    if errNum is -128 then
      return "{\"ok\":true,\"cancelled\":\"dismissed\"}"
    end if
    return "{\"ok\":false,\"error\":\"picker_failed\",\"detail\":\"" & esc(errText) & "\"}"
  end try

  -- `with multiple selections allowed` returns a list. Coerced anyway, because
  -- one file is the commonest pick and "one came back a different shape from
  -- four" is exactly the trap that caught the Windows side.
  if class of chosen is not list then set chosen to {chosen}

  set acc to ""
  repeat with f in chosen
    if acc is not "" then set acc to acc & ","
    set acc to acc & "\"" & esc(POSIX path of f) & "\""
  end repeat

  return "{\"ok\":true,\"paths\":[" & acc & "]}"
end answerFor
