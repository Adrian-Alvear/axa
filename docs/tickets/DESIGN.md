# AXA Tickets: design

Adrian's words: *"like a ticketing system at work: you get three, four requests, agent 1 takes 'improve status
line', agent 2 takes appearance, agent 3 this... as many agents as requests, so we're faster"*.

One message with several requests becomes several **tickets**. Independent tickets run **in parallel**, each in
its own worktree session; overlapping ones are serialized or merged. When a batch is done, an **integrator** merges
the branches into one local batch branch, runs the checks once and starts a milestone review. Nothing is pushed or
merged to main: the user decides.

```
 user message ──intake──▶ tickets (new) ──planner──▶ ready / waits-on ──dispatch──▶ in_progress (worktree session)
                                                                                         │ worker: axa-ticket update
                                       done ◀──integrator (axa/batch-<n>, checks, review)◀── in_review
                                       (a conflict or failing check reopens only that ticket)
```

## 1. Ticket

One JSON file per ticket, `<data dir>/T-<n>.json` (data dir: `$AXA_TICKETS_DIR`, else ui.json
`tickets.dir`, else `<AXA home>/tickets`). Batches are `<data dir>/batches/batch-<n>.json`.

| field | meaning |
|---|---|
| `id` | `T-123` (a counter in `<data dir>/counter`) |
| `title` | short imperative title |
| `request` | the user's words, **verbatim** |
| `acceptance` | list of testable criteria ("`npm run check` passes", "status line shows the branch") |
| `project`, `repo`, `base` | project name, repo path, base branch (default: the repo's current branch) |
| `context` | the **context pack**: `files` [{path, lines?, why}], `attachments` (paste/screenshot paths), `notes` (CLAUDE.md, handoff "Next up" / "Decisions"), `decisions`, `constraints` ("never push", "keep the look"...) |
| `size` | S / M / L (estimate) |
| `depends_on` | ticket ids that must be `done` first |
| `touches` | files/folders it will likely touch (the planner's overlap input); `area` free tags |
| `ui` | true for a visual change (the integrator takes screenshots) |
| `status` | `new` / `ready` / `in_progress` / `needs_you` / `in_review` / `done` / `failed` |
| `session`, `branch`, `worktree` | the worker session, `axa/t-<n>`, its folder |
| `batch` | the batch it was dispatched in |
| `links` | `diff`, `shots` [paths], `review` (milestone review id) |
| `log` | [{at, by, text}] short, newest last (capped at 50) |

**Transitions** (`src/core/tickets.mjs`, enforced by the store):

| from | to |
|---|---|
| new | ready, failed |
| ready | in_progress, new, failed |
| in_progress | needs_you, in_review, failed, ready |
| needs_you | in_progress, in_review, failed |
| in_review | done, in_progress (reopened), failed |
| failed | ready |
| done | in_progress (reopened) |

A **worker** may only set `in_progress`, `needs_you`, `in_review`, `failed` on its own ticket; `done` is the
integrator's (checked work, merged into the batch branch).

## 2. Intake: the `tickets` skill

`skills/tickets/SKILL.md`, for the commander. It splits the message into one ticket per distinct request
(numbered/bulleted items, "also", "and another thing", separate sentences asking for separate things), asks
nothing the context answers (project, base branch, checks come from the repo), creates them with the
`create_tickets` tool and shows them back as one compact table. `src/core/intake.mjs` holds the deterministic
parts: a fallback splitter (`splitRequests`, used by `axa tickets new` and tests), title/touches/ui/size guesses,
and `contextPack()`: CLAUDE.md, the handoff's "Next up"/"Decisions to keep", files the request names that exist
(with `git grep -n` line hits for `backticked` identifiers), attached paste paths, and the constraints
(always: no push, no merge to main, stay in the worktree; plus any found in the words: "don't push",
"keep the look", "don't touch X").

## 3. Planner

`src/core/planner.mjs`, pure:
- **overlap**: two tickets overlap when a `touches` path equals or contains the other's (folder prefix), or they
  share an `area` tag. Overlapping tickets are **merged** when both are small (S) and new, else **serialized**
  (the later one gets `depends_on` the earlier one).
- **schedule**: runnable = `ready` with every dependency `done`, and no overlap with a ticket in progress. At most
  `maxParallel` (ui.json `tickets.maxParallel`, default **4**) run at once; the rest stay `ready` (queued).
- **budget**: if the account's 5-hour or weekly limit is above `tickets.budgetStop` (default 90 %), nothing new
  starts ("queued: usage at 93 %").

## 4. Dispatch

`src/core/ticket-dispatch.mjs`. For each runnable ticket: `open_session` with `worktree: "t-<n>"` on its base
branch (a dependent ticket starts from the batch branch that contains its dependencies), writes
`.axa-ticket/BRIEF.md` (the whole ticket: request, acceptance, context pack, constraints, how to report) and
`.axa-ticket/ticket.json` into the worktree (git-excluded), and when the session is ready, `start_goal`:

> Ticket T-12: <title>. Read .axa-ticket/BRIEF.md first. Done when: <acceptance>; the project's checks pass;
> your work is committed on axa/t-12; and you ran `axa-ticket update T-12 --status in_review --log "<what, checks>"`.

**Workers report** with `axa-ticket` (in the plugin's `bin/`, so on every session's PATH). It never talks to the
hub (workers can't reach its token or the axa CLI, by policy): it appends to `.axa-ticket/updates.jsonl` in its
own worktree. The hub reads those files (every 5 s) and applies them to that ticket only, through the same
transition rules. The hub also follows the session itself: `waiting` → `needs_you`, back to `working` →
`in_progress`, `failed`/`exited`/closed → `failed`; a turn that ends with commits but no update → `in_review`
with a log line saying the worker didn't report.

## 5. Integrate

`src/core/integrate.mjs`. When every ticket of a batch is `in_review` (or `failed`), in a separate worktree on
`axa/batch-<n>` (from the newest base): merge each ticket branch (`--no-ff`). A conflict is retried once ignoring
whitespace (the trivial case); still conflicting → merge aborted, **only that ticket** is reopened
(`in_progress`, its session told which files collide with which ticket, and to merge `axa/batch-<n>` into its
branch). Then the project's checks once (`npm run check`, else `npm test`, else the verify script; or
`tickets.checks`). If they fail, the merges are replayed one at a time with the checks after each, and the first
ticket whose merge breaks them is reopened (the others are kept). UI tickets get screenshots (`scripts/shot.mjs`
on `ticket.preview`, saved under `<data dir>/shots/<id>/`). Passing tickets become `done`, and a milestone review
(`review_changes`) of the batch branch starts (config `tickets.review`, default on). The batch branch stays
local: **never pushed, never merged to main**.

## 6. Visibility

- **API** (token-protected like the rest): `GET /api/tickets` (`?status=`), `GET /api/tickets/:id`,
  `POST /api/tickets` (create one or many), `POST /api/tickets/:id` (update: status, log, fields),
  `POST /api/tickets/plan`, `POST /api/tickets/dispatch`, `GET /api/tickets/batches`,
  `POST /api/tickets/batches/:n/integrate`. Every change logs a `Ticket` event (so `/events` streams it).
- **CLI**: `axa tickets [--json] [--status s]`, `axa ticket <id>`, `axa ticket update <id> --status s --log "..."`,
  `axa tickets new "<message>" --project p`, `axa tickets go` (plan + dispatch), `axa tickets integrate <n>`.
- **Commander tools**: `create_tickets`, `list_tickets`, `update_ticket`, `dispatch_tickets`.
- **Web console**: a Tickets board (columns by status, one compact card per ticket).

**For the desktop app's team overview**, per ticket: `id, title, status, project, session (→ the session's
card), branch, batch, size, depends_on, updated, log.at(-1)`, plus per batch `{ n, project, branch, state:
open|integrating|integrated|failed, tickets, checks: {ok, cmd}, review: {id, verdict} }`. One row per ticket,
grouped by batch; `needs_you` tickets link to the Needs-you card of their session.

## 7. Speed

Demo: `node scripts/tickets-demo.mjs <scratch dir> [--mode sequential|parallel|both]`. It builds a sample repo
(`textkit`: a tiny Node library and a page), starts a **separate test hub** (its own port, `AXA_HOME` and tmux
socket, `AXA_EXTRA_ROOTS` = the scratch dir), sends one message with 4 requests, and times it from dispatch until
every ticket is done or failed: once with `maxParallel` 1 (sequential) and once with 4 (parallel).

**Measured** (2026-12-17, first run): intake split the message into 4 tickets with separate `touches`
(src/slug.mjs, src/truncate.mjs, index.html, src/words.mjs). The planner found no overlap and all 4 started at
the same moment, in 4 worktree sessions. Every session then stopped at Claude Code's folder-trust prompt for the
scratch repo, and the hub moved each ticket to `needs_you` with the trust hint. Trusting a folder is the user's
decision (the trust command, run by the user on `<scratch>/textkit`), so the timed comparison waits for that; the
speedup goes here after it.

## Turning it on in the live AXA (Adrian approves separately)

Nothing changes in the live hub until it runs this code. Then:
1. Merge `axa/tickets` into the live branch and `axa restart` (sessions keep running).
2. Tickets are on by default with dispatch **manual** (`axa tickets go` or the commander's `dispatch_tickets`);
   for automatic dispatch and integration set in `~/.axa/ui.json`:
   `"tickets": { "auto": true, "maxParallel": 4, "budgetStop": 90, "review": true }`.
3. Trust each project once (`axa trust <project>`) so ticket worktrees don't stop on the trust prompt.
4. Talk to the commander as usual; "split this into tickets" (or several requests in one message) uses the skill.
