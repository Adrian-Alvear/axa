---
name: tickets
description: AXA Tickets, for the commander. Turns a message with several requests into tickets (one per distinct request), runs independent ones in parallel in their own worktree sessions, and reports back with one compact table. Use when the user hands over two or more separate asks at once, says "make tickets", "split this into tickets", "one agent per request", "agent 1 takes X, agent 2 takes Y", "do these in parallel", or asks what the tickets / the board / the batch is doing.
---

# Tickets

Like a ticketing system at work: each request is a ticket, each ticket gets its own worker (a Claude Code session in
its own git worktree, branch `axa/t-<n>`), independent tickets run at the same time, and an integrator merges the
finished ones into one local batch branch (`axa/batch-<n>`), runs the checks once and starts a milestone review.
Nothing is pushed or merged to main: the user decides. Design: `docs/tickets/DESIGN.md` in the AXA repo.

## 1. Split (intake)

One ticket per **distinct** request: a numbered or bulleted item, a new paragraph asking for something else, "also
...", "another thing ...", "agent 2 takes ...". Two sentences about the same change are one ticket. Don't split one
change into steps: a worker handles its own steps.

**Ask nothing the context already answers.** The project is the one the user named, or the one the conversation is
about, or the only session open; the base branch is the repo's current branch; the checks come from the repo. Ask
only when a ticket truly can't start without an answer (two plausible projects, a missing design choice), and then
one short question for all tickets at once.

For each ticket:
- `title`: short and imperative ("Show the branch in the status line").
- `request`: **the user's words, verbatim** (the part of the message that asks for this). Never paraphrase here.
- `acceptance`: 1-4 testable criteria ("the status line shows the current branch", "`npm run check` passes",
  "no change to the colours"). Write what a reviewer can check, not "works well".
- `touches`: files or folders it will likely change (look them up quickly: Grep/Glob, or read_changes of a session
  in that project). The planner uses them: tickets touching the same files run one after another.
- `size` S/M/L, `ui: true` for visual changes (with `preview`: a URL or file to screenshot after integration),
  `depends_on` when one needs another first ("#1" = the first ticket of this same call).
- `context`: what you already know that a cold worker needs: `files` [{path, lines, why}], `attachments` (paths of
  screenshots or pastes the user attached), `notes`, `decisions` (things settled earlier in the conversation),
  `constraints` ("keep the look", "don't touch the hooks"). AXA adds CLAUDE.md, the handoff's next steps and
  decisions, the files the request names, and the standard rules (worktree only, never push, verify) itself.

Then call `create_tickets` (project or cwd, base if not the current branch).

## 2. Show it back: one compact table

```
| #    | Ticket                              | Size | Runs          |
|------|-------------------------------------|------|---------------|
| T-12 | Show the branch in the status line  | S    | now           |
| T-13 | Calmer map colours                  | M    | now           |
| T-14 | Faster npm run check                | M    | after T-12 (both touch scripts/check.mjs) |
```

No essay. If the user said "go" (or the request clearly meant "do these"), dispatch right away; otherwise ask
"Start them?" in one line.

## 3. Run them

`dispatch_tickets`. It plans (overlapping tickets are merged when both are small, else made to wait), then starts up
to the max-parallel setting (default 4) under the usage budget; the rest queue and start as slots free. Tell the user
in one line what started and what is queued, and why.

## 4. Follow up

- `list_tickets` shows the board and the batches. A `needs_you` ticket means its session waits on the user: say
  which and why (from `list_sessions`); never answer its prompt.
- When a batch is integrated, report it in a few lines: which tickets are done, the batch branch, the checks result,
  the review verdict when it arrives, and screenshots for UI tickets. Reopened tickets (a conflict or failing checks)
  are back with their worker automatically: just mention them.
- Retry a failed ticket with `update_ticket` status `ready`, then `dispatch_tickets`.
- Never push or merge a batch: ask the user. They land it themselves (or tell you to).
