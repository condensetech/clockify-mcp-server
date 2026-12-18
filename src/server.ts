import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { version } from "../package.json";
import { type ClockifySettings, clockify, projectLabel, round2 } from "./clockify.ts";

// Clients differ in which half they show the model: Claude Code passes only structuredContent,
// and a client without structured output support can only pass the text. So each must carry
// everything the agent needs, and a tool description must not promise a text format.
const ok = <T extends Record<string, unknown>>(text: string, structuredContent: NoInfer<T>) => ({
  content: [{ type: "text" as const, text }],
  structuredContent,
});

const ListProjectsOutput = z.object({
  projects: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      clientName: z.string().nullish(),
    }),
  ),
});
type ListProjectsOutput = z.infer<typeof ListProjectsOutput>;

const weekday = (date: string) =>
  Temporal.PlainDate.from(date).toLocaleString("en-US", { weekday: "short" });

const IN_PROFILE_TIME_ZONE = "in the user's Clockify profile time zone";
const Day = (what: string) => z.iso.date().describe(`${what}, YYYY-MM-DD, ${IN_PROFILE_TIME_ZONE}`);
const Clock = (what: string) =>
  z.iso.time({ precision: -1 }).describe(`${what}, HH:MM, ${IN_PROFILE_TIME_ZONE}`);

const NewTimeEntry = z.object({
  project: z
    .string()
    .describe('Project name, case-insensitive (e.g. "acme"), or its id from list_projects'),
  client: z
    .string()
    .optional()
    .describe("Client name, case-insensitive; needed when several projects share the name"),
  task: z.string().optional().describe("Task name within the project, case-insensitive"),
  date: Day("Entry date: the day the entry starts"),
  start: Clock("Start time"),
  end: Clock("End time"),
  description: z.string().optional(),
  billable: z.boolean().optional().describe("Omit to use the project default"),
});

const LogTimeEntry = NewTimeEntry.extend({
  allowOverlap: z
    .boolean()
    .optional()
    .describe("Pass true only when the user wants this entry despite overlapping an existing one"),
});

const TimeEntryChange = NewTimeEntry.partial().extend({
  id: z.string().describe("Time entry id from list_time_entries or log_time"),
  project: NewTimeEntry.shape.project.min(1).optional(),
  task: NewTimeEntry.shape.task
    .unwrap()
    .min(1)
    .optional()
    .describe(NewTimeEntry.shape.task.description ?? ""),
  billable: z.boolean().optional().describe("Omit to keep the entry's value"),
  confirm: z
    .boolean()
    .optional()
    .describe("Pass true only after the user confirms an entry longer than 12 hours"),
});

const UpdateTimeEntriesOutput = z.object({
  updated: z.array(
    z.object({
      id: z.string(),
      project: z.string().nullable(),
      client: z.string().nullable(),
      date: z.string(),
      start: z.string(),
      end: z.string().nullable(),
      hours: z.number().nullable(),
    }),
  ),
  failed: z.array(TimeEntryChange.extend({ error: z.string() })),
});
type UpdateTimeEntriesOutput = z.infer<typeof UpdateTimeEntriesOutput>;

const LogTimeOutput = z.object({
  created: z.array(
    z.object({
      id: z.string(),
      project: z.string(),
      client: z.string().nullable(),
      date: z.string(),
      start: z.string(),
      end: z.string(),
      hours: z.number(),
    }),
  ),
  failed: z.array(LogTimeEntry.extend({ error: z.string() })),
  totalHours: z.number(),
});
type LogTimeOutput = z.infer<typeof LogTimeOutput>;

const ListTimeEntriesOutput = z.object({
  entries: z.array(
    z.object({
      id: z.string(),
      project: z.string().nullable(),
      client: z.string().nullable(),
      task: z.string().nullable(),
      description: z.string(),
      date: z.string(),
      start: z.string(),
      end: z.string().nullable(),
      hours: z.number().nullable(),
      billable: z.boolean(),
    }),
  ),
  days: z.array(z.object({ date: z.string(), hours: z.number() })),
  totalHours: z.number(),
});
type ListTimeEntriesOutput = z.infer<typeof ListTimeEntriesOutput>;

const DeleteTimeEntriesOutput = z.object({
  deleted: z.array(z.string()),
  failed: z.array(z.object({ id: z.string(), error: z.string() })),
});
type DeleteTimeEntriesOutput = z.infer<typeof DeleteTimeEntriesOutput>;

// Off when unset. Any value it does not know, empty included, stops the server rather than
// leaving the write tools on unnoticed.
export function readOnlyFlag(value: string | undefined): boolean {
  if (value === undefined) return false;
  const v = value.trim().toLowerCase();
  if (v === "1" || v === "true") return true;
  if (v === "0" || v === "false") return false;
  throw new Error(`CLOCKIFY_READ_ONLY must be 1 or true, 0 or false: got "${value}"`);
}

export function createServer({
  readOnly = false,
  ...settings
}: ClockifySettings & { readOnly?: boolean }) {
  const server = new McpServer({ name: "clockify", version });
  const { projects, logTime, updateTimeEntries, timeEntries, deleteTimeEntries } =
    clockify(settings);
  // In read-only mode a description must not send the agent to a tool that isn't there.
  const unlessReadOnly = (text: string) => (readOnly ? "" : text);

  const tools = [
    server.registerTool(
      "list_projects",
      {
        title: "List Clockify projects",
        description:
          "Active projects the user can log time to in their Clockify workspace, each with its client and id." +
          unlessReadOnly(" Pass the id as log_time's project."),
        outputSchema: ListProjectsOutput,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
      },
      async () => {
        const list = (await projects()).map((p) => ({
          id: p.id,
          name: p.name,
          clientName: p.clientName,
        }));
        return ok<ListProjectsOutput>(
          list.map((p) => `${projectLabel(p.name, p.clientName)} [${p.id}]`).join("\n"),
          { projects: list },
        );
      },
    ),

    server.registerTool(
      "log_time",
      {
        title: "Log time entries",
        description:
          `Create one or more Clockify time entries. Pass every entry in a single call — one call for a whole week. ` +
          `Dates and times are ${IN_PROFILE_TIME_ZONE}; the server converts them to UTC. You compute the dates. ` +
          "An entry that overlaps one the user already has fails, naming it, and the others are still created.",
        inputSchema: z.object({ entries: z.array(LogTimeEntry).min(1) }),
        outputSchema: LogTimeOutput,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      async ({ entries }) => {
        const created: LogTimeOutput["created"] = [];
        const failed: LogTimeOutput["failed"] = [];
        const lines: string[] = [];
        let totalHours = 0;

        for (const outcome of await logTime(entries)) {
          const e = outcome.entry;
          if ("error" in outcome) {
            failed.push({ ...e, error: outcome.error });
            lines.push(
              `FAILED ${projectLabel(e.project, e.client)} ${e.date} ${e.start}–${e.end}: ${outcome.error}`,
            );
            continue;
          }
          const { id, project, client, hours } = outcome;
          created.push({ id, project, client, date: e.date, start: e.start, end: e.end, hours });
          totalHours += hours;
          lines.push(
            `${projectLabel(project, client)} — ${weekday(e.date)} ${e.date} ${e.start}–${e.end} (${hours}h)`,
          );
        }
        const total = round2(totalHours);
        lines.push(`${created.length} created, ${failed.length} failed, ${total}h total`);
        return ok<LogTimeOutput>(lines.join("\n"), { created, failed, totalHours: total });
      },
    ),

    server.registerTool(
      "list_time_entries",
      {
        title: "List time entries",
        description:
          `List the user's Clockify time entries whose entry date falls between two dates (inclusive), ${IN_PROFILE_TIME_ZONE}, ` +
          "with the hours per entry date." +
          unlessReadOnly(" Returns entry ids for update_time_entries and delete_time_entries."),
        inputSchema: z.object({
          from: Day("First entry date"),
          to: Day("Last entry date, inclusive"),
        }),
        outputSchema: ListTimeEntriesOutput,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
      },
      async ({ from, to }) => {
        const entries = await timeEntries(from, to);
        const what = (e: (typeof entries)[number]) =>
          e.project
            ? `${projectLabel(e.project, e.client)}${e.task ? ` / ${e.task}` : ""}`
            : "no project";
        const first = Temporal.PlainDate.from(from);
        // Every date in range, so a date with no entries shows up as 0h rather than as a gap.
        const days = Array.from({ length: first.until(to).days + 1 }, (_, i) => {
          const date = first.add({ days: i }).toString();
          const hours = entries.reduce((n, e) => (e.date === date ? n + (e.hours ?? 0) : n), 0);
          return { date, hours: round2(hours) };
        });
        const total = round2(days.reduce((n, d) => n + d.hours, 0));
        const lines = entries.map(
          (e) =>
            `${e.date} ${e.start}–${e.end ?? "running"} ${what(e)}${
              e.description ? ` — ${e.description}` : ""
            } (${e.hours ?? "?"}h${e.billable ? ", billable" : ""}) [${e.id}]`,
        );
        // With no entries every date is 0h, and with a single date its total is the overall one.
        if (!lines.length) lines.push("No entries.");
        else if (days.length > 1)
          lines.push("", ...days.map((d) => `${weekday(d.date)} ${d.date}: ${d.hours}h`));
        lines.push(`${total}h total`);
        return ok<ListTimeEntriesOutput>(lines.join("\n"), { entries, days, totalHours: total });
      },
    ),

    server.registerTool(
      "update_time_entries",
      {
        title: "Update time entries",
        description:
          "Change existing Clockify time entries by id, from list_time_entries or log_time. Pass only the fields that change, and the rest stay as they are. " +
          `A new project without a task drops the entry's task. Dates and times are ${IN_PROFILE_TIME_ZONE}.`,
        inputSchema: z.object({ entries: z.array(TimeEntryChange).min(1) }),
        outputSchema: UpdateTimeEntriesOutput,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
      },
      async ({ entries }) => {
        const updated: UpdateTimeEntriesOutput["updated"] = [];
        const failed: UpdateTimeEntriesOutput["failed"] = [];
        const lines: string[] = [];
        for (const u of await updateTimeEntries(entries)) {
          if ("error" in u) {
            failed.push({ ...u.change, error: u.error });
            lines.push(`FAILED ${u.change.id}: ${u.error}`);
            continue;
          }
          updated.push(u);
          const what = u.project ? projectLabel(u.project, u.client) : "no project";
          lines.push(
            `${what} — ${weekday(u.date)} ${u.date} ${u.start}–${u.end ?? "running"} (${u.hours ?? "?"}h) [${u.id}]`,
          );
        }
        lines.push(`${updated.length} updated, ${failed.length} failed`);
        return ok<UpdateTimeEntriesOutput>(lines.join("\n"), { updated, failed });
      },
    ),

    server.registerTool(
      "delete_time_entries",
      {
        title: "Delete time entries",
        description:
          "Permanently delete Clockify time entries by id. Get ids from list_time_entries or log_time.",
        inputSchema: z.object({ ids: z.array(z.string()).min(1).describe("Time entry ids") }),
        outputSchema: DeleteTimeEntriesOutput,
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: true,
        },
      },
      async ({ ids }) => {
        const { deleted, failed } = await deleteTimeEntries(ids);
        const text = [
          ...failed.map((f) => `FAILED ${f.id}: ${f.error}`),
          `Deleted ${deleted.length}, failed ${failed.length}`,
        ].join("\n");
        return ok<DeleteTimeEntriesOutput>(text, { deleted, failed });
      },
    ),
  ];
  // Decided by each tool's annotations, so a new tool needs nothing else to stay out of read-only mode.
  if (readOnly) for (const tool of tools) if (!tool.annotations?.readOnlyHint) tool.remove();

  return server;
}
