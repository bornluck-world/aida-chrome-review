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

on run argv
  set thePrompt to item 1 of argv
  set startIn to item 2 of argv

  -- Asking to come forward. The agent is not the foreground app — Chrome is —
  -- so without this the dialog can open behind the browser that asked for it,
  -- which is the complaint pick.ps1's invisible owner window answers. This
  -- needs no Accessibility permission; if it does not take, the dialog is
  -- still a real dialog and still answerable from the Dock.
  tell me to activate

  try
    if startIn is "" then
      set chosen to choose file with prompt thePrompt with multiple selections allowed
    else
      set chosen to choose file with prompt thePrompt default location (POSIX file startIn) with multiple selections allowed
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
end run
