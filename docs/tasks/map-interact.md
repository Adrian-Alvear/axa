# Task: the live map shows agents interacting (fan-out, report-back, hand-offs)

Repo: /home/adrianwsl/axa, branch axa-v2. The lanes (src/tui/lanes.mjs) and the motion layer (src/tui/alive.mjs) are
already in place. Commit locally in small commits using
`git -c user.name="Adrian Alvear" -c user.email=adrianalvear09@gmail.com commit`, and end every message with
"Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>". Copy this spec to docs/tasks/map-interact.md in the first
commit. Never push or merge. Don't restart or write to the user's daemon (4747); don't touch ~/.axa or ~/.claude.json.

## Why
The user's own example: a session builds a browser, then fans out 5 review agents in parallel (resources, design,
usability, security, code quality). Each agent works and reports back, and the session fixes things. The user wants
to SEE that on the live map: agents interacting with each other and with their session, the commander talking to
sessions, and work flowing between them. Packets, branches and the heartbeat already move. What is missing is
*interaction*: things travelling between agents and sessions, both ways.

## Build
Each item is a real event, never decoration. The "reduced" motion setting keeps only the colour changes, and "off"
keeps everything still.

1. **Fan-out.** When a session starts 2 or more agents within a few seconds, their branches burst out together
   (staggered by a frame or two). The session's lane shows a small "⇉ 5 in parallel" tag while they run.
2. **Report-back.** When an agent finishes:
   - a ✓ packet travels back up its branch into the parent lane;
   - the parent's "doing" text briefly shows "← security: done" (with the agent's short result if the data has it,
     a few words);
   - then the branch folds.
   A failed agent sends a red ✕ packet back.
3. **Agent to agent.** If the data shows one agent messaging or handing off to another (SendMessage/teammates, or an
   agent spawning a sub-agent), draw a brief arc or connector between the two rows with a packet along it. Nested
   sub-agents hang one level deeper.
4. **Session to commander.** When a session reports done or needs you, a packet travels up the gutter to the AXA lane.
   The reverse direction (commander to session) already exists. Show both directions.
5. **Hand-offs between sessions.** link_sessions links show as a dim dotted connector in the gutter between the two
   lanes. When a link fires, a packet runs from one lane to the other.
6. **Gates.** While the verify gate or review gate (reviewer-gate) is running on a session, its lane shows a small
   gate glyph. It passes with a green flash or sends the work back with an amber flash.
7. **Demo.** Extend the harness ticker so these all happen in the demo: fan-outs of 3 to 5, report-backs including
   one failure, an agent-to-agent message, links firing, gates passing and sending back, and sessions reporting to
   AXA.

Use the data AXA already has: helper agents per session, the activity events, links and review state. Where a needed
signal does not exist yet, add the smallest daemon-side event for it (with a test), and say so in the report.

## Checks
- Pure tests for each interaction: positions over time, the fan-out stagger, report-back path, the arc between rows,
  gutter packets in both directions, link connector placement, gate states, and the reduced/off modes.
- `npm run check` passes.
- The hub stays at about 5% of a core or less on the demo (measure it and report the number).
- Demo harness: copy /tmp/axa-map/harness to /tmp/axa-map/harness-4859 if it isn't there, and run it on port 4859.
  The 4858 and 4860 demos are stopped and should stay stopped.
- Screenshots: a burst of 8 frames ~150 ms apart at 200x55 during a fan-out and report-back, plus one at 100x30,
  saved under /tmp/axa-map/interact/.
- Leave a demo script /tmp/axa-map/interact/try.sh that starts the 4859 demo and opens the hub on it, and a stop.sh.
- Report in 8 lines or fewer: what moves and why, any new daemon events, the CPU number, and that the user needs
  `q`, `axa restart`, then `axa` to see it.
