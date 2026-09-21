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

-- Put the panel up, and put it in front.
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

  if startIn is "" then
    return choose file with prompt thePrompt with multiple selections allowed
  else
    return choose file with prompt thePrompt default location (POSIX file startIn) with multiple selections allowed
  end if
end chooseFiles

on run argv
  set thePrompt to item 1 of argv
  set startIn to item 2 of argv

  try
    set chosen to my chooseFiles(thePrompt, startIn)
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
end run
