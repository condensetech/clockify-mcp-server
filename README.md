# clockify-mcp-server

[![M8ven Score](https://m8ven.ai/badge/mcp/condensetech-clockify-mcp-server-02xjra)](https://m8ven.ai/mcp/condensetech-clockify-mcp-server-02xjra?s=readme)

Log time to your Clockify projects by asking your agent.

> "add 4h on ACME every morning this week and 4h on Evil Corp every afternoon"
>
> → one `log_time` call, 10 entries created, 40h total.

A local stdio MCP server to run with your own API key. Nothing is shared or hosted. It ships
as a single file with no dependencies that `npx` starts in a moment.

| Tool                  | What it does                              |
| --------------------- | ----------------------------------------- |
| `list_projects`       | Shows active projects you can log time to |
| `log_time`            | Creates entries in bulk                   |
| `list_time_entries`   | Shows time entries between two dates      |
| `update_time_entries` | Changes entries                           |
| `delete_time_entries` | Deletes entries                           |

**Times are in your Clockify profile time zone**. You say `09:00`, the server reads
`settings.timeZone` from your Clockify profile and converts to UTC.

**Approval prompts come from your agent, not from this server**. Whether you are asked before
each call is up to your harness and its permission settings. The server marks the `list_*`
tools **read-only** and `delete_time_entries` **destructive**.

In short, **anything your API key can do, the tools can too**.

**To restrict the agent to read-only tools**, set `CLOCKIFY_READ_ONLY=1`.

To turn off a single tool instead, use your harness's own setting (e.g. in Claude Code a
`permissions.deny` rule for `mcp__clockify__delete_time_entries`).

## Use it 🚀

**1. Have [Node](https://nodejs.org) 20 or later**. Check with `node --version`.

**2. Get your Clockify API key**:

Clockify → your avatar → Preferences → **ADVANCED** tab → Manage API keys → **GENERATE NEW**

**3. Register the server with your agent**:

```sh
claude mcp add clockify -s user -e CLOCKIFY_API_KEY=<key> -- npx -y @condensetech/clockify-mcp-server@latest
```

`-s user` writes it to your personal config so it loads in **every** project (the default
scope, `local`, would bind it to the current directory).

<details>
<summary><b>Other harnesses</b> (Cursor, VS Code, Zed, Claude Desktop…)</summary>

Add this to its MCP config:

```json
{
  "mcpServers": {
    "clockify": {
      "command": "npx",
      "args": ["-y", "@condensetech/clockify-mcp-server@latest"],
      "env": { "CLOCKIFY_API_KEY": "<key>" }
    }
  }
}
```

</details>

**`@latest` means updates are automatic**: each time your harness starts the server, `npx`
checks the registry and runs the newest release, a new major version included. If tools
change or break after an update, read the [changelog](CHANGELOG.md), or pin the previous
exact version.

**To choose when to update**, pin an exact version instead (`@<version>`) and change it
when you want to update.

<details>
<summary><b>Registered with <code>@1</code>?</b></summary>

With `npm` 10 and earlier (shipped with Node 20 and 22), `npx` only checks the registry for a tag
like `@latest`: a cached version that satisfies a range counts as installed, so you are still on
the first version you ran.

Replace `@1` with `@latest` in your harness's MCP config (for Claude Code: `claude mcp remove clockify`,
then the command above) and restart it: the next start runs the newest release.

</details>

**4. Check it** in a fresh session:

```
list my clockify projects
log 2 hours on <project> today from 09:00 to 11:00, description test
show my clockify entries for this week
delete that entry
```

Open the Clockify UI after the second prompt and confirm the entry reads **09:00–11:00**.
If it shows a different time, your Clockify profile time zone is not what you think it is,
fix it in Clockify preferences.

### Environment

| Variable             | Required | Notes                                                                                          |
| -------------------- | -------- | ---------------------------------------------------------------------------------------------- |
| `CLOCKIFY_API_KEY`   | yes      | Preferences → Advanced → Manage API keys                                                       |
| `CLOCKIFY_API_BASE`  | no       | Regional hosts: `https://euc1.clockify.me/api/v1` (EU), `euw2` (UK), `use2` (US), `apse2` (AU) |
| `CLOCKIFY_READ_ONLY` | no       | `1` or `true` offers only the read-only tools, `0` or `false` all of them                      |

Time is logged to your active workspace: the one selected in Clockify. To use another,
switch to it in Clockify.

### If something goes wrong

- `CLOCKIFY_API_KEY is not set` — the key did not reach the server process. Put it in the
  harness config's `env`, not in your shell.
- `Ambiguous project "x". Candidates: …` — deliberate. The server refuses to guess; use
  one of the listed names. Projects with the same name under different clients are listed
  as `Name (Client)`: name the client too, or pass the project id from `list_projects`.
- **404s on every call** — your workspace is on a regional host. Set `CLOCKIFY_API_BASE`.
- **Entries land at the wrong hour** — check your Clockify profile time zone (see step 4
  of "Use it").

## Contribute

Setup, checks and pull request rules are in [`CONTRIBUTING.md`](CONTRIBUTING.md).
