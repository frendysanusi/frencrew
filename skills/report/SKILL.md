---
name: report
description: Ends a frencrew automation run by saying whether it found anything worth a person's attention. Use when a message asks you to finish with the report skill.
---

# Report

This run started on a schedule, and nobody is watching it. When the work is done, tell frencrew
whether a person should look at the result.

End your last message with one line, and nothing after it:

- `REPORT: <the result, in one sentence>` when the person will want to read this run. The
  sentence is shown in their inbox, so make it stand on its own: "Two of the five links on the
  pricing page are broken."
- `REPORT: nothing` only when the message asked you to check, watch or look for something, and
  there was nothing: no change, no news, every check passed. frencrew then files the run away
  unread.

Which one:

- The message asked to be told *if* or *when* something is the case ("tell me if the build
  is red", "let me know when the price drops"), and it is not the case: `nothing`.
- The message asked for an answer, a summary, a list or anything else to read: that is the
  result. Report it, however small. Never `nothing`.
- The message said to always tell them, or asked for the outcome either way: report it.
- You could not do the work: report what stopped you.
- In doubt: report it. A run filed away by mistake is never seen.

Rules:

- Write the line once, as plain text, as the very last line.
- Put the details above it, in the message. The line is only the headline.
