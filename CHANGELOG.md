# Changelog

Versions follow [semver](https://semver.org). Adopters run `@latest`, so every release reaches them, a new major
included. A major is kept for what the agent can't adapt to: see [what counts as breaking](RELEASING.md#what-counts-as-breaking).

## [1.3.0](https://github.com/condensetech/clockify-mcp-server/compare/v1.2.0...v1.3.0) (2026-12-18)

### Features

- read-only mode, set with CLOCKIFY_READ_ONLY ([c56f69d](https://github.com/condensetech/clockify-mcp-server/commit/c56f69d0ab71d7c12d9858911cd0558be267c8b5)), closes [#29](https://github.com/condensetech/clockify-mcp-server/issues/29)

## [1.2.0](https://github.com/condensetech/clockify-mcp-server/compare/v1.1.0...v1.2.0) (2026-12-17)

### Features

- list_time_entries shows billable and the hours per entry date ([1c02dcd](https://github.com/condensetech/clockify-mcp-server/commit/1c02dcdac51d1c937bc3f956ae2d47a4fa5d7116)), closes [#27](https://github.com/condensetech/clockify-mcp-server/issues/27)
- log_time refuses entries that overlap existing ones ([7220787](https://github.com/condensetech/clockify-mcp-server/commit/7220787d34c7477557aa47aa84d47c854df0da64)), closes [#24](https://github.com/condensetech/clockify-mcp-server/issues/24)

### Bug Fixes

- show project ids in list_projects' text output ([22cd76a](https://github.com/condensetech/clockify-mcp-server/commit/22cd76af22d9fe66f4d07e719ee4822de28c893f)), closes [#25](https://github.com/condensetech/clockify-mcp-server/issues/25)

## [1.1.0](https://github.com/condensetech/clockify-mcp-server/compare/v1.0.2...v1.1.0) (2026-12-09)

### Features

- update_time_entries, to change an entry without deleting it ([ea89507](https://github.com/condensetech/clockify-mcp-server/commit/ea8950724784b4883098090f85a293df877164f8))

### Bug Fixes

- bundle only the version from package.json ([f46ad7d](https://github.com/condensetech/clockify-mcp-server/commit/f46ad7dce8a891229590fc2f6586ba1427947409))
- preserve the original start when updating only the end time ([2ce4e9e](https://github.com/condensetech/clockify-mcp-server/commit/2ce4e9eaaff30ad005eb5b013c31669018a66de0))
- update_time_entries asks before saving an entry longer than 12 hours, and rejects empty names ([c5f0fac](https://github.com/condensetech/clockify-mcp-server/commit/c5f0faccced98c8ea1cfd1d2c05134799e0d8940))

## [1.0.2](https://github.com/condensetech/clockify-mcp-server/compare/v1.0.1...v1.0.2) (2026-11-11)

Back to a minified bundle, reverting 1.0.1. Unminified, the bundle doubled to 985 kB
without becoming readable: 98% of it is the bundled dependencies (the MCP SDK, zod and a
Temporal polyfill), not this server. To see what `npx` runs, read `src/`: npm provenance
ties the published file to the commit that built it.

### Bug Fixes

- publish minified bundle again ([fe4922a](https://github.com/condensetech/clockify-mcp-server/commit/fe4922ae7d916dc3d02032c7e72b74a5450f61db))

## [1.0.1](https://github.com/condensetech/clockify-mcp-server/compare/v1.0.0...v1.0.1) (2026-11-06)

### Bug Fixes

- publish unminified bundle ([c1623eb](https://github.com/condensetech/clockify-mcp-server/commit/c1623eb2580b48d13494b814c5c089d66e3887d7))

## [1.0.0](https://github.com/condensetech/clockify-mcp-server/compare/v0.1.0...v1.0.0) (2026-11-06)

No code changes, just the official stable version to set the `@1` floor. If you registered
the MCP with `@0` at the end, you should now change it to receive any following minor and
patch updates:

- `claude mcp remove clockify`
- `claude mcp add clockify -s user -e CLOCKIFY_API_KEY=<key> -- npx -y @condensetech/clockify-mcp-server@1`

## 0.1.0 — 2026-11-05

First npm release: `npx -y @condensetech/clockify-mcp-server@0` runs the server on Node 20
or later, with no bun and no clone.

- `list_projects`, `log_time`, `list_time_entries`, `delete_time_entries`.
