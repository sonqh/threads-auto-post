---
name: specctx-run
description: Run the spec-ctx loop in an OpenSpec project. Use on "run", "continue", "next task", "build this", "carry on", and on a first message that describes a change to build. The engine picks the next action. The skill acts on it until the change reaches the archive or a human must decide.
---

# specctx-run

Run `specctx` as `npx spec-ctx` when it is not installed.

## The loop

1. Run `specctx next --json`. Read `action`, `change` (`<c>`), `task` (`<t>`), `command`, `reason`, and `human`.
2. Act on `action` as the table below says.
3. Run `specctx handoff write`.
4. Repeat from step 1 until `action` is `stop` or `human` is true.

## Actions

- `plan`: take the change name from the request of the user in kebab case. That name is `<c>`. Run the command in the `command` field when no change exists. It is `specctx new change <c>`. Find the existing requirements before you write a delta. Run `specctx query <term>` first. Then run `specctx context <c>`. A new proposal may cite no IDs yet, so the query comes first. Read one with `specctx bundle <id>`, never `openspec show`. Write each artifact in the order that `next` gives, from the `Planning artifacts` section below. `next` prints the file to write as its `command` while planning is open. Take every ID from `specctx id new REQ <CAP>` and `specctx id new SCN <CAP> --for <REQ>`. `id new` reserves nothing. A second call before `specctx build` returns the same ID. When the change needs several IDs of one kind, run `specctx id new --count <n>` once. Give every task a `[REQ-...]` citation and a `Verify:` code span. Then run `specctx check --strict` and `specctx gate --strict`. The gate runs the native validate and the spec-length check. Fix every finding. Then run `specctx next --json` and run the command it prints. This is the plan stop. `next` returns `ask` with `human: true` until the human approves the question. You never resolve a plan question yourself. After the approval, run `specctx commit plan <c>` before the first `task start` of `<c>`.
- `cite`: run `specctx query --change <c> --kind req`. Add the `[REQ-...]` citation and a `Verify:` code span to the task line named in `task`. Run `specctx check`. Continue.
- `start`: run `specctx task start <t>`. Read the bundle it prints. Each card ends with trust labels. Act on a line marked `verified` or `fresh`. Reread a line marked `stale since`, `unverified`, or `no evidence` with `specctx bundle <ID>` before you build on it. Continue.
- `work`: implement the task. Tag code with `// REQ-...`. Tag tests with `// Covers: REQ-...`. Then run `specctx task done <t>`. When `task done` prints `warning: untracked files left out of the commit`, name each listed file in the task line. Then run `specctx task reopen <t> "<why>"` and `specctx task done <t>`, or tell the lead. Never commit the file yourself.
- `fix`: read `reason`. It holds the tail of the failed Verify output. Fix the cause. Run `specctx task done <t>` again.
- `repair`: run the command in the `command` field. For stale evidence it is `specctx task reverify <c>`. It runs each Verify group once and writes the evidence. It commits nothing. `specctx commit archive <c>` commits the evidence later. When a run fails, sort the failure into one case. A regression: fix the code and run `next` again. An obsolete Verify: stop and tell the human. An environment fault, such as a missing tool or network: report it and stop. Never weaken a Verify to make it pass. A `verify_drift` state means the Verify changed. `task reverify` asks a human and prints `blocked:`. Stop there.
- `gate`: run `specctx gate --strict`. Fix every finding. For an `evidence-invalid` or `verify-drift` finding, go back to step 1. `next` returns `repair` for it. Run the gate again until it exits 0.
- `archive`: when `human` is true, run `specctx handoff ask --change <c> "archive <c>?"` and stop. This is the archive stop. `next` returns `ask` until the human approves the question. You never resolve an archive question yourself. After a rejection, `next` returns `archive` with `human: true` again. When `human` is false, the user approved or `[loop] archive` is `auto`. Then run each step under `operations.archive.guidance` in `openspec/config.yaml`. Then run the command in the `command` field. It is the native `specctx archive`. OpenSpec stays the authority on the grammar. Then run `specctx check --strict` and `specctx handoff write`. Then run `specctx commit archive <c>`. Read each `left out:` line it prints, and tell the user about each file.
- `ask`: print `reason`. It is the open question. Stop. You never resolve a plan, archive, or drift question yourself. The human does, with `specctx handoff resolve <n> --approve "<answer>"` or `--reject "<answer>"`. A rejection keeps the stop. Any other question takes `specctx handoff resolve <n> "<answer>"`.
- `stop`: print `reason`. Stop.

## Planning artifacts

The change folder is `openspec/changes/<c>/`. Write the four files in this order. Each later file needs the earlier ones. A change that adds no spec behavior sets `skip_specs: true` in its `.openspec.yaml` and writes no spec file.

- `proposal.md`: the sections `## Why`, `## What Changes`, `## Layer and benefit`, and `## Out of scope`. Name the layer of the change and its measurable benefit. Keep it under the word limit in `rules` of `openspec/config.yaml`.
- `specs/<capability>/spec.md`: one file for each capability that changes. Start a new capability with a `## Purpose` of one sentence. Then use the delta headers `## ADDED Requirements`, `## MODIFIED Requirements`, `## REMOVED Requirements`, and `## RENAMED Requirements`. A requirement is `### Requirement: <ID> <title>` with a sentence that holds `SHALL`. Each requirement has at least one `#### Scenario: <ID> <title>` with `- **WHEN**` and `- **THEN**` lines. A MODIFIED block holds the whole requirement and keeps every scenario title.
- `design.md`: the sections `## Context`, `## Decisions`, and `## Risks / Trade-offs`. Each decision is `- D<n> <text>` and names an ADR or says that it creates one.
- `tasks.md`: groups as `## 1. <name>`, and tasks as `- [ ] 1.1 <text> [REQ-...] Verify: \`<command>\``. A task cites at least one requirement and names the command that proves it.

The `rules` and `context` of `openspec/config.yaml` apply to every artifact. Read them before you write.

## Rules

- This skill overrides the upstream `openspec-propose` skill. The `plan` bullet holds the planning steps. It reads specs with `specctx bundle` or `specctx query`, not `openspec show`. It never runs the closing `/opsx:apply`.
- Never tick a checkbox by hand. `specctx task done` is the only way a task closes.
- Write no commit with git yourself. With `[loop] commit = "task"`, `task done` commits each task, and `specctx commit` writes the plan and archive commits. With `"off"` these commands write nothing, and the user commits.
- Never use `--manual` on a task with a Verify command.
- Never call `/opsx:apply`. This skill replaces it.
- To write a MODIFIED block, run `specctx bundle <REQ> --block`. It prints the block as it sits in the spec file. A MODIFIED block keeps every scenario title unchanged.
- `gate` counts the Refs line in the 500 characters of a requirement.
- The CHANGELOG entry goes under `## Unreleased`, never under a released version.
- After an edit under `skills/`, run `bun run build && node dist/cli.js init --skills --force` to refresh the copies.
- Never read `openspec/specs/` or `openspec/changes/*/specs/` directly. Use the bundle from `task start` or `specctx bundle <id>`.
- Stop on any `action` not in the list above. Print the object and ask the user.
- Keep no state in your context. A new session starts the same loop again with step 1.
