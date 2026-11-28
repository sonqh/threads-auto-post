# spec-ctx bugs observed during adoption

Environment: `spec-ctx@0.6.0`, Node.js 24, npm 11, Linux. Upstream: [sonqh/spec-ctx](https://github.com/sonqh/spec-ctx).

## SCX-01 · Explicit executable in npm examples does not exist

- Reproduce: run `npm exec --yes --package=spec-ctx@0.6.0 -- spec-ctx init --help`.
- Actual: the shell exits 127 with `spec-ctx: not found`. The package manifest registers only `specctx`. The README also writes both forms as CLI commands.
- Expected: examples distinguish the npm package name from the executable. The implicit-bin form `npx -y spec-ctx@0.6.0` can still work.
- Workaround: install the package locally and use `npm exec -- specctx init --all`, or explicitly name `specctx` after `--`.

## SCX-02 · Failed Verify can hide the failing test output

- Reproduce: give a task a Verify command that prints failure diagnostics to stdout and exits nonzero. Run `specctx task start <task>`, then `specctx task done <task>`.
- Actual: during a failing Vitest run, the CLI printed npm's stderr lifecycle summary and the exit code. The assertion and test name in stdout were absent. Running the Verify command directly surfaced both.
- Expected: failed Verify runs surface both output streams, or print a path to a log holding them.
- Workaround: run the Verify command directly to diagnose the failure, then use `task done` again to record passing evidence.
