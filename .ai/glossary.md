# Words that mean something special here

| Word | Meaning | Where |
| --- | --- | --- |
| Owner | The person who uses MINION. Only they approve | `packages/core/src/instructions.ts` |
| Manager, `lead` | The same role. Texts for people say "Manager", code says `lead` | `LEAD_ROLE` |
| Worker | A role at work on a task | `AgentRole` |
| Adviser | A role in a chat without a task. It only reads | `AgentRole` |
| Direct agent | The one agent of a project without a team. Stored as a role, but no member of the team | `DIRECT_ROLE` |
| Turn | One run of an agent, from prompt to outcome | `TurnRecord` |
| Session | One conversation with a provider, with many turns. It can be replaced while the task goes on | `SessionRecord` |
| Handoff | What the next session of a task is told about the work so far | `packages/contracts/src/handoff.ts` |
| Lane | Who carries out what the scheduler picked: lead, role, direct, worker | `Candidate` |
| Hold | A reason to wait that somebody has to lift | `HoldRecord` |
| Gate | One check of `minion.json` | `GateDef` |
| Review flag | Something in a change that a reviewer should see. Some kinds need the owner | `packages/contracts/src/gates.ts` |
| Report | A task that ends in a text, without commits | `TaskKind` |
| Door | Where a visitor came in: `pc`, `phone`, `home` | `Door` |
| Epoch | Identifies one state of the database. A new one makes every page load again | `Store` |
| Manual, project manual | The feature that writes `AGENTS.md` and rules for users' projects. Not this harness | `packages/contracts/src/manual.ts` |
