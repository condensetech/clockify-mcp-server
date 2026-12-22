import { afterEach, beforeEach, expect, test } from "bun:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { PAGE_SIZE } from "./clockify.ts";
import { createServer, readOnlyFlag } from "./server.ts";

const USER = { id: "u1", activeWorkspace: "ws1", settings: { timeZone: "Europe/Rome" } };
const filler = (prefix: string, n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, name: `Filler ${prefix}${i}` }));
const PROJECTS = [
  { id: "p1", name: "Acme" },
  ...filler("fp", PAGE_SIZE - 1),
  { id: "p2", name: "Evil Corp", clientName: "Evil Inc" },
  { id: "p3", name: "Sales", clientName: "Acme Ltd" },
  { id: "p4", name: "Sales", clientName: "Evil Inc" },
];
const TASKS: Record<string, unknown[]> = {
  p1: [...filler("ft", PAGE_SIZE), { id: "t1", name: "Design" }],
};

type Call = { method: string; path: string; query: URLSearchParams; body?: unknown };
let calls: Call[] = [];
let user: object = USER;
// What Clockify holds now: a test changes these between tool calls, as someone would in its UI.
let projects = PROJECTS;
let projectTasks = TASKS;
let timeEntries: unknown[] = [];
let nextId = 1;

const json = (data: unknown, status = 200) => Response.json(data, { status });
function paged(list: unknown[], query: URLSearchParams) {
  const size = Number(query.get("page-size") ?? 50);
  const page = Number(query.get("page") ?? 1);
  return Response.json(list.slice((page - 1) * size, page * size), {
    headers: { "Last-Page": String(page * size >= list.length) },
  });
}

// Clockify matches an entry's start against [start, end), but with both shifted back by the
// profile time zone's offset (verified live with Europe/Rome).
function inShiftedWindow(entries: unknown[], query: URLSearchParams) {
  const shifted = (key: string) => {
    const at = Temporal.Instant.from(query.get(key) ?? "");
    const offset = at.toZonedDateTimeISO(USER.settings.timeZone).offsetNanoseconds;
    return at.subtract({ nanoseconds: offset });
  };
  const [from, to] = [shifted("start"), shifted("end")];
  return entries.filter((e) => {
    const start = Temporal.Instant.from(
      (e as { timeInterval: { start: string } }).timeInterval.start,
    );
    return Temporal.Instant.compare(start, from) >= 0 && Temporal.Instant.compare(start, to) < 0;
  });
}

function clockify(method: string, path: string, query: URLSearchParams, body: unknown) {
  if (method === "GET" && path === "/user") return json(user);
  if (method === "GET" && path === "/workspaces/ws1/projects") return paged(projects, query);
  const tasks = path.match(/^\/workspaces\/ws1\/projects\/(\w+)\/tasks$/);
  if (method === "GET" && tasks) return paged(projectTasks[tasks[1]] ?? [], query);
  if (method === "POST" && path === "/workspaces/ws1/time-entries") {
    const { start, end, projectId, description } = body as Record<string, string>;
    if (description === "reject") return new Response("project is archived", { status: 400 });
    const id = `te${nextId++}`;
    const project = projects.find((p) => p.id === projectId);
    // The fake's projects all default to non-billable.
    const { billable = false } = body as { billable?: boolean };
    timeEntries.push(entry(id, start, end, { projectId, project, billable }));
    return json({ id, billable }, 201);
  }
  if (method === "GET" && path === "/workspaces/ws1/user/u1/time-entries")
    return paged(inShiftedWindow(timeEntries, query), query);
  if (method === "DELETE" && path === "/workspaces/ws1/user/u1/time-entries") {
    const ids = query.get("time-entry-ids")?.split(",") ?? [];
    if (ids.includes("outage")) return new Response("upstream down", { status: 503 });
    return ids.includes("missing")
      ? new Response("Time entry with ID missing doesn't belong to Workspace", { status: 400 })
      : json(ids.map((id) => ({ id })));
  }
  const one = path.match(/^\/workspaces\/ws1\/time-entries\/(\w+)$/);
  const found = one && timeEntries.find((e) => (e as { id: string }).id === one[1]);
  if (method === "GET" && one)
    return found && query.get("hydrated") === "true"
      ? json(found)
      : new Response("not found", { status: 404 });
  if (method === "PUT" && one)
    return found ? json({ id: one[1] }) : new Response("not found", { status: 404 });
  if (method === "DELETE" && one)
    return one[1] === "missing"
      ? new Response("not found", { status: 404 })
      : new Response(null, { status: 204 });
  return new Response(`unexpected ${method} ${path}`, { status: 500 });
}

const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const path = url.pathname.replace(/^.*?\/api\/v1/, "");
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ method, path, query: url.searchParams, body });
  return clockify(method, path, url.searchParams, body);
}) as typeof fetch;

let client: Client;

async function connect(apiKey: string | undefined, readOnly = false) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer({ apiKey, fetch: fakeFetch, readOnly }).connect(serverSide);
  client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
}

beforeEach(async () => {
  calls = [];
  user = USER;
  projects = PROJECTS;
  projectTasks = TASKS;
  timeEntries = [];
  nextId = 1;
  await connect("test-key");
});

afterEach(async () => {
  await client.close();
});

const call = (name: string, args: Record<string, unknown> = {}) =>
  client.callTool({ name, arguments: args });
const text = (r: Awaited<ReturnType<typeof call>>) =>
  (r.content as { type: string; text: string }[]).map((c) => c.text).join("\n");

test("list_projects returns every project, past the first page", async () => {
  const r = await call("list_projects");
  expect(r.isError).toBeFalsy();
  const { projects } = r.structuredContent as { projects: unknown[] };
  expect(projects).toHaveLength(203);
  expect(projects[0]).toEqual({ id: "p1", name: "Acme" });
  expect(projects[200]).toEqual({ id: "p2", name: "Evil Corp", clientName: "Evil Inc" });
  expect(text(r)).toStartWith("Acme [p1]\nFiller fp0 [fp0]\n");
  expect(text(r)).toEndWith(
    "\nEvil Corp (Evil Inc) [p2]\nSales (Acme Ltd) [p3]\nSales (Evil Inc) [p4]",
  );
});

test("log_time creates what it can and reports each failure", async () => {
  const r = await call("log_time", {
    entries: [
      { project: "acme", task: "design", date: "2026-08-18", start: "09:00", end: "13:00" },
      {
        project: "evil",
        date: "2026-08-18",
        start: "14:00",
        end: "15:30",
        billable: false,
        description: "review",
      },
      { project: "nope", date: "2026-08-18", start: "16:00", end: "17:00" },
      { project: "Acme", date: "2026-08-19", start: "09:00", end: "10:00", description: "reject" },
    ],
  });

  expect(r.isError).toBeFalsy();
  expect(r.structuredContent).toMatchObject({
    created: [
      { id: "te1", project: "Acme", date: "2026-08-18", start: "09:00", end: "13:00", hours: 4 },
      { id: "te2", project: "Evil Corp", start: "14:00", end: "15:30", hours: 1.5 },
    ],
    failed: [
      { project: "nope", error: expect.stringContaining('Unknown project "nope"') },
      { project: "Acme", description: "reject", error: expect.stringContaining("400") },
    ],
    totalHours: 5.5,
  });
  expect(text(r)).toContain("2 created, 2 failed, 5.5h total");

  const posts = calls.filter((c) => c.method === "POST").map((c) => c.body);
  expect(posts[0]).toEqual({
    start: "2026-08-18T07:00:00Z",
    end: "2026-08-18T11:00:00Z",
    projectId: "p1",
    taskId: "t1",
  });
  expect(posts[1]).toEqual({
    start: "2026-08-18T12:00:00Z",
    end: "2026-08-18T13:30:00Z",
    projectId: "p2",
    description: "review",
    billable: false,
  });
  expect(posts).toHaveLength(3);
});

const valid = { project: "Acme", date: "2026-08-18", start: "09:00", end: "10:00" };

test("log_time tells projects with the same name apart by their client", async () => {
  const r = await call("log_time", { entries: [{ ...valid, project: "sales", client: "evil" }] });
  expect(r.structuredContent).toMatchObject({
    created: [{ id: "te1", project: "Sales", client: "Evil Inc", hours: 1 }],
    failed: [],
  });
  expect(text(r)).toContain("Sales (Evil Inc) — Tue 2026-08-18 09:00–10:00 (1h)");
  const posts = calls.filter((c) => c.method === "POST").map((c) => c.body);
  expect(posts).toEqual([expect.objectContaining({ projectId: "p4" })]);
});

test("log_time names each candidate's client when the project is ambiguous or the client unknown", async () => {
  const r = await call("log_time", {
    entries: [
      { ...valid, project: "Sales" },
      { ...valid, project: "Sales", client: "nobody" },
    ],
  });
  const { failed } = r.structuredContent as { failed: { error: string }[] };
  expect(failed.map((f) => f.error)).toEqual([
    'Ambiguous project "Sales". Candidates: Sales (Acme Ltd), Sales (Evil Inc) — pass client, or the project id from list_projects',
    'Unknown client "nobody". Candidates: Evil Inc, Acme Ltd — call list_projects',
  ]);
  expect(text(r)).toContain("FAILED Sales (nobody) 2026-08-18");
  expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
});

test("log_time accepts a project id from list_projects in place of its name", async () => {
  const r = await call("log_time", { entries: [{ ...valid, project: "p4" }] });
  expect(r.structuredContent).toMatchObject({
    created: [{ project: "Sales", client: "Evil Inc" }],
    failed: [],
  });
  const posts = calls.filter((c) => c.method === "POST").map((c) => c.body);
  expect(posts).toEqual([expect.objectContaining({ projectId: "p4" })]);
});

test("log_time lists only the 10 closest projects when none matches", async () => {
  const r = await call("log_time", { entries: [{ ...valid, project: "Evil Crop" }] });
  const { failed } = r.structuredContent as { failed: { error: string }[] };
  expect(failed[0].error).toStartWith(
    'Unknown project "Evil Crop". Candidates: Evil Corp (Evil Inc), ',
  );
  expect(failed[0].error).toEndWith(" …and 193 more — call list_projects");
});

test.each([
  ["a day-first date", { date: "18/08/2026" }],
  ["a date that does not exist", { date: "2026-02-31" }],
  ["a single-digit hour", { start: "9:00" }],
  ["an hour past 23", { start: "25:00" }],
  ["minutes past 59", { end: "10:99" }],
  ["24:00", { end: "24:00" }],
  ["seconds", { start: "09:00:00" }],
])("log_time rejects %s before calling Clockify", async (_, bad) => {
  const r = await call("log_time", { entries: [{ ...valid, ...bad }] });
  expect(r.isError).toBe(true);
  expect(calls).toHaveLength(0);
});

test("list_time_entries rejects a date that does not exist before calling Clockify", async () => {
  const r = await call("list_time_entries", { from: "2026-02-30", to: "2026-03-01" });
  expect(r.isError).toBe(true);
  expect(calls).toHaveLength(0);
});

const entry = (id: string, start: string, end: string | null, extra: object = {}) => ({
  id,
  timeInterval: { start, end },
  project: { name: "Acme" },
  task: null,
  billable: false,
  ...extra,
});

test("list_time_entries pages until Last-Page and converts back to the profile time zone", async () => {
  const full = Array.from({ length: PAGE_SIZE }, (_, i) =>
    entry(`e${i}`, "2026-08-17T07:00:00Z", "2026-08-17T08:00:00Z"),
  );
  timeEntries = [...full, entry("last", "2026-08-18T07:00:00Z", "2026-08-18T09:15:00Z")];

  const r = await call("list_time_entries", { from: "2026-08-17", to: "2026-08-23" });
  expect(r.isError).toBeFalsy();
  const { entries, totalHours } = r.structuredContent as {
    entries: Record<string, unknown>[];
    totalHours: number;
  };
  expect(entries).toHaveLength(201);
  expect(entries[200]).toEqual({
    id: "last",
    project: "Acme",
    client: null,
    task: null,
    description: "",
    date: "2026-08-18",
    start: "09:00",
    end: "11:15",
    hours: 2.25,
    billable: false,
  });
  expect(totalHours).toBe(202.25);

  const pages = calls.filter((c) => c.path.endsWith("/time-entries"));
  expect(pages.map((c) => c.query.get("page"))).toEqual(["1", "2"]);
});

test("list_time_entries returns exactly the entries whose entry date is in range", async () => {
  timeEntries = [
    entry("sunday-before", "2026-08-16T21:30:00Z", "2026-08-16T22:30:00Z"),
    entry("monday-midnight", "2026-08-16T22:00:00Z", "2026-08-16T23:00:00Z"),
    entry("sunday-late", "2026-08-23T21:30:00Z", "2026-08-23T22:30:00Z"),
    entry("sunday-last-second", "2026-08-23T21:59:59Z", "2026-08-23T22:30:00Z"),
    entry("monday-after", "2026-08-23T22:00:00Z", "2026-08-23T23:00:00Z"),
  ];
  const r = await call("list_time_entries", { from: "2026-08-17", to: "2026-08-23" });
  const { entries } = r.structuredContent as { entries: { id: string; date: string }[] };
  expect(entries.map((e) => [e.id, e.date])).toEqual([
    ["monday-midnight", "2026-08-17"],
    ["sunday-late", "2026-08-23"],
    ["sunday-last-second", "2026-08-23"],
  ]);
});

test("list_time_entries reports a running time entry without counting its duration", async () => {
  timeEntries = [
    entry("done", "2026-08-18T07:00:00Z", "2026-08-18T08:00:00Z", { description: "standup" }),
    entry("running", "2026-08-18T08:00:00Z", null),
  ];
  const r = await call("list_time_entries", { from: "2026-08-18", to: "2026-08-18" });
  expect(r.structuredContent).toMatchObject({
    entries: [
      { id: "done", hours: 1, end: "10:00" },
      { id: "running", hours: null, end: null },
    ],
    totalHours: 1,
  });
  expect(text(r)).toContain("2026-08-18 09:00–10:00 Acme — standup (1h) [done]");
  expect(text(r)).toContain("10:00–running Acme (?h) [running]");
});

test("list_time_entries names each entry's project with its client, and its task", async () => {
  timeEntries = [
    entry("both", "2026-08-18T07:00:00Z", "2026-08-18T08:00:00Z", {
      project: { name: "Sales", clientName: "Evil Inc" },
      task: { name: "Design" },
    }),
    entry("no-client", "2026-08-18T08:00:00Z", "2026-08-18T09:00:00Z", {
      task: { name: "Design" },
    }),
    entry("no-project", "2026-08-18T09:00:00Z", "2026-08-18T10:00:00Z", { project: null }),
  ];
  const r = await call("list_time_entries", { from: "2026-08-18", to: "2026-08-18" });
  expect(r.structuredContent).toMatchObject({
    entries: [
      { id: "both", project: "Sales", client: "Evil Inc", task: "Design" },
      { id: "no-client", project: "Acme", client: null, task: "Design" },
      { id: "no-project", project: null, client: null, task: null },
    ],
  });
  expect(text(r)).toContain("09:00–10:00 Sales (Evil Inc) / Design (1h) [both]");
  expect(text(r)).toContain("10:00–11:00 Acme / Design (1h) [no-client]");
  expect(text(r)).toContain("11:00–12:00 no project (1h) [no-project]");
});

test("list_time_entries marks billable entries", async () => {
  timeEntries = [
    entry("billed", "2026-08-18T07:00:00Z", "2026-08-18T08:00:00Z", { billable: true }),
    entry("internal", "2026-08-18T08:00:00Z", "2026-08-18T09:00:00Z"),
  ];
  const r = await call("list_time_entries", { from: "2026-08-18", to: "2026-08-18" });
  expect(r.structuredContent).toMatchObject({
    entries: [
      { id: "billed", billable: true },
      { id: "internal", billable: false },
    ],
  });
  expect(text(r)).toContain("09:00–10:00 Acme (1h, billable) [billed]");
  expect(text(r)).toContain("10:00–11:00 Acme (1h) [internal]");
});

test("list_time_entries totals every date in range, with 0h where there are no entries", async () => {
  timeEntries = [
    entry("wed", "2026-08-19T07:00:00Z", "2026-08-19T09:30:00Z"),
    entry("mon-1", "2026-08-17T07:00:00Z", "2026-08-17T11:00:00Z"),
    // Starts on Monday in Rome, ends on Tuesday: it counts for Monday, its entry date.
    entry("mon-late", "2026-08-17T21:00:00Z", "2026-08-17T23:00:00Z"),
    entry("wed-running", "2026-08-19T10:00:00Z", null),
  ];
  const r = await call("list_time_entries", { from: "2026-08-17", to: "2026-08-23" });
  expect(r.structuredContent).toMatchObject({
    days: [
      { date: "2026-08-17", hours: 6 },
      { date: "2026-08-18", hours: 0 },
      { date: "2026-08-19", hours: 2.5 },
      { date: "2026-08-20", hours: 0 },
      { date: "2026-08-21", hours: 0 },
      { date: "2026-08-22", hours: 0 },
      { date: "2026-08-23", hours: 0 },
    ],
    totalHours: 8.5,
  });
  expect(text(r)).toEndWith(
    "\n\nMon 2026-08-17: 6h\nTue 2026-08-18: 0h\nWed 2026-08-19: 2.5h\nThu 2026-08-20: 0h\n" +
      "Fri 2026-08-21: 0h\nSat 2026-08-22: 0h\nSun 2026-08-23: 0h\n8.5h total",
  );
});

test("list_time_entries leaves out the per-date totals for a single date", async () => {
  timeEntries = [entry("only", "2026-08-18T07:00:00Z", "2026-08-18T08:00:00Z")];
  const r = await call("list_time_entries", { from: "2026-08-18", to: "2026-08-18" });
  expect(r.structuredContent).toMatchObject({ days: [{ date: "2026-08-18", hours: 1 }] });
  expect(text(r)).toBe("2026-08-18 09:00–10:00 Acme (1h) [only]\n1h total");
});

test("list_time_entries says so when there is nothing, without a 0h line per date", async () => {
  const r = await call("list_time_entries", { from: "2026-08-17", to: "2026-08-19" });
  expect(r.structuredContent).toMatchObject({
    entries: [],
    days: [
      { date: "2026-08-17", hours: 0 },
      { date: "2026-08-18", hours: 0 },
      { date: "2026-08-19", hours: 0 },
    ],
    totalHours: 0,
  });
  expect(text(r)).toBe("No entries.\n0h total");
});

const acme = (id: string, start: string, end: string | null) =>
  entry(id, start, end, { projectId: "p1" });
const listCalls = () =>
  calls.filter((c) => c.method === "GET" && c.path.endsWith("/user/u1/time-entries"));

test("log_time refuses an entry that overlaps an existing one, and creates the rest", async () => {
  timeEntries = [acme("old", "2026-08-18T07:00:00Z", "2026-08-18T11:00:00Z")];
  const r = await call("log_time", {
    entries: [
      { ...valid, start: "09:00", end: "13:00" },
      { ...valid, project: "evil", start: "12:00", end: "14:00" },
      { ...valid, start: "13:00", end: "14:00" },
      { ...valid, project: "evil", start: "08:00", end: "09:00" },
    ],
  });
  expect(r.structuredContent).toMatchObject({
    created: [
      { project: "Acme", start: "13:00", end: "14:00" },
      { project: "Evil Corp", start: "08:00", end: "09:00" },
    ],
    failed: [
      {
        project: "Acme",
        error:
          "Already logged: Acme 2026-08-18 09:00–13:00 [old]. Log it again only if the user asks to: pass allowOverlap: true.",
      },
      {
        project: "evil",
        error:
          "Overlaps Acme 2026-08-18 09:00–13:00 [old]. Ask the user; if they want both, pass allowOverlap: true.",
      },
    ],
  });
  expect(text(r)).toContain("FAILED Acme 2026-08-18 09:00–13:00: Already logged");
  expect(listCalls()).toHaveLength(1);
});

test("log_time refuses entries that overlap each other, and a retried call", async () => {
  const entries = [
    { ...valid, start: "09:00", end: "10:00" },
    { ...valid, project: "evil", start: "09:30", end: "10:30" },
  ];
  const first = await call("log_time", { entries });
  expect(first.structuredContent).toMatchObject({
    created: [{ id: "te1" }],
    failed: [
      {
        project: "evil",
        error: expect.stringContaining("Overlaps Acme 2026-08-18 09:00–10:00 [te1]."),
      },
    ],
  });

  const retry = await call("log_time", { entries: entries.slice(0, 1) });
  expect(retry.structuredContent).toMatchObject({
    created: [],
    failed: [
      { error: expect.stringContaining("Already logged: Acme 2026-08-18 09:00–10:00 [te1].") },
    ],
  });
  expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
});

test("log_time sees an entry from the day before and a running time entry", async () => {
  timeEntries = [
    acme("late", "2026-08-17T21:00:00Z", "2026-08-17T23:00:00Z"),
    acme("timer", "2026-08-18T14:00:00Z", null),
  ];
  const r = await call("log_time", {
    entries: [
      { ...valid, start: "00:30", end: "02:00" },
      { ...valid, start: "15:00", end: "17:00" },
      { ...valid, start: "02:00", end: "03:00" },
    ],
  });
  expect(r.structuredContent).toMatchObject({
    created: [{ start: "02:00", end: "03:00" }],
    failed: [
      { error: expect.stringContaining("Overlaps Acme 2026-08-17 23:00–01:00 [late].") },
      { error: expect.stringContaining("Overlaps Acme 2026-08-18 16:00–running [timer].") },
    ],
  });
});

test("log_time creates an overlapping entry the user allowed, without reading the existing ones", async () => {
  timeEntries = [acme("old", "2026-08-18T07:00:00Z", "2026-08-18T11:00:00Z")];
  const r = await call("log_time", {
    entries: [{ ...valid, start: "09:00", end: "13:00", allowOverlap: true }],
  });
  expect(r.structuredContent).toMatchObject({ created: [{ id: "te1" }], failed: [] });
  expect(listCalls()).toHaveLength(0);
});

const stored = (id: string, start: string, end: string | null, extra: object = {}) => ({
  ...entry(id, start, end),
  projectId: "p1",
  task: { name: "Design" },
  taskId: "t1",
  description: "old",
  billable: true,
  tagIds: ["tag1"],
  customFieldValues: [{ customFieldId: "cf1", timeEntryId: id, value: "PO-7", name: "PO" }],
  type: "REGULAR",
  ...extra,
});
const puts = () =>
  calls.filter((c) => c.method === "PUT").map((c) => [c.path.split("/").pop(), c.body]);

test("update_time_entries sends each entry back whole, with only the given fields changed", async () => {
  timeEntries = [
    stored("e1", "2026-08-18T07:00:00Z", "2026-08-18T08:00:00Z"),
    stored("e2", "2026-08-18T21:00:00Z", "2026-08-18T23:00:00Z"),
    stored("e3", "2026-08-18T09:00:00Z", null),
  ];
  const r = await call("update_time_entries", {
    entries: [
      { id: "e1", description: "new" },
      { id: "e2", date: "2026-08-20", end: "01:30" },
      { id: "e3", start: "11:30" },
      { id: "e1", start: "10:30" },
      { id: "e1", date: "2026-08-19" },
      { id: "missing", billable: false },
    ],
  });

  expect(r.isError).toBeFalsy();
  const kept = {
    billable: true,
    description: "old",
    projectId: "p1",
    taskId: "t1",
    tagIds: ["tag1"],
    customFields: [{ customFieldId: "cf1", value: "PO-7" }],
    type: "REGULAR",
  };
  expect(puts()).toEqual([
    [
      "e1",
      { ...kept, start: "2026-08-18T07:00:00Z", end: "2026-08-18T08:00:00Z", description: "new" },
    ],
    ["e2", { ...kept, start: "2026-08-20T21:00:00Z", end: "2026-08-20T23:30:00Z" }],
    ["e1", { ...kept, start: "2026-08-19T07:00:00Z", end: "2026-08-19T08:00:00Z" }],
  ]);
  expect(r.structuredContent).toMatchObject({
    updated: [
      {
        id: "e1",
        project: "Acme",
        client: null,
        date: "2026-08-18",
        start: "09:00",
        end: "10:00",
        hours: 1,
      },
      { id: "e2", date: "2026-08-20", start: "23:00", end: "01:30", hours: 2.5 },
      { id: "e1", date: "2026-08-19", start: "09:00", end: "10:00", hours: 1 },
    ],
    failed: [
      { id: "e3", start: "11:30", error: expect.stringContaining("running time entry") },
      { id: "e1", start: "10:30", error: expect.stringContaining("pass end") },
      { id: "missing", billable: false, error: expect.stringContaining("404") },
    ],
  });
  expect(text(r)).toContain("Acme — Tue 2026-08-18 09:00–10:00 (1h) [e1]");
  expect(text(r)).toContain("FAILED missing:");
  expect(text(r)).toEndWith("3 updated, 3 failed");
});

test("update_time_entries resolves a new project and task the way log_time does", async () => {
  timeEntries = [
    stored("e1", "2026-08-18T07:00:00Z", "2026-08-18T08:00:00Z"),
    stored("e2", "2026-08-18T08:00:00Z", "2026-08-18T09:00:00Z", { task: null, taskId: null }),
    stored("e3", "2026-08-18T09:00:00Z", "2026-08-18T10:00:00Z", {
      project: null,
      projectId: null,
    }),
    stored("e5", "2026-08-18T10:00:00Z", "2026-08-18T11:00:00Z", {
      project: { name: "Evil Corp", clientName: "Evil Inc" },
      projectId: "p2",
      task: null,
      taskId: null,
    }),
  ];
  const r = await call("update_time_entries", {
    entries: [
      { id: "e1", project: "sales", client: "evil" },
      { id: "e2", task: "design" },
      { id: "e3", task: "design" },
      { id: "e1", client: "evil" },
      { id: "missing", client: "evil" },
      { id: "e1", project: "acme", description: "x" },
      { id: "e5", project: "acme", task: "design" },
    ],
  });

  const moves = puts().map(([id, body]) => {
    const { projectId, taskId } = body as { projectId?: string; taskId?: string };
    return [id, projectId, taskId];
  });
  expect(moves).toEqual([
    ["e1", "p4", undefined],
    ["e2", "p1", "t1"],
    ["e1", "p1", "t1"],
    ["e5", "p1", "t1"],
  ]);
  expect(r.structuredContent).toMatchObject({
    updated: [
      { id: "e1", project: "Sales", client: "Evil Inc" },
      { id: "e2", project: "Acme" },
      { id: "e1", project: "Acme" },
      { id: "e5", project: "Acme", client: null },
    ],
    failed: [
      { id: "e3", error: expect.stringContaining("no project") },
      { id: "e1", error: expect.stringContaining("pass project") },
      { id: "missing", error: expect.stringContaining("pass project") },
    ],
  });
});

test("update_time_entries changes billable and start, and keeps the clock time across a DST change", async () => {
  timeEntries = [
    stored("e1", "2026-08-18T07:00:00Z", "2026-08-18T08:00:00Z"),
    stored("e4", "2026-10-24T07:00:00Z", "2026-10-24T08:00:00Z"),
  ];
  const r = await call("update_time_entries", {
    entries: [
      { id: "e1", billable: false },
      { id: "e1", start: "08:30" },
      { id: "e4", date: "2026-10-26" },
    ],
  });
  const sent = puts().map(([id, body]) => {
    const { start, end, billable } = body as { start: string; end: string; billable: boolean };
    return [id, start, end, billable];
  });
  expect(sent).toEqual([
    ["e1", "2026-08-18T07:00:00Z", "2026-08-18T08:00:00Z", false],
    ["e1", "2026-08-18T06:30:00Z", "2026-08-18T08:00:00Z", true],
    ["e4", "2026-10-26T08:00:00Z", "2026-10-26T09:00:00Z", true],
  ]);
  expect(r.structuredContent).toMatchObject({
    updated: [{}, { hours: 1.5 }, { date: "2026-10-26", start: "09:00", end: "10:00" }],
  });
});

test("update_time_entries leaves a running time entry running", async () => {
  timeEntries = [
    stored("e3", "2026-08-18T09:00:00Z", null, {
      project: null,
      projectId: null,
      task: null,
      taskId: null,
    }),
  ];
  const r = await call("update_time_entries", { entries: [{ id: "e3", description: "new" }] });
  expect(puts()).toHaveLength(1);
  expect(puts()[0][1]).not.toHaveProperty("end");
  expect(text(r)).toContain("no project — Tue 2026-08-18 11:00–running (?h) [e3]");
});

test("update_time_entries asks before saving an entry longer than 12 hours", async () => {
  timeEntries = [stored("e1", "2026-08-18T21:00:00Z", "2026-08-18T23:00:00Z")];
  const asked = await call("update_time_entries", { entries: [{ id: "e1", start: "00:30" }] });
  expect(asked.structuredContent).toMatchObject({
    updated: [],
    failed: [{ id: "e1", error: expect.stringContaining("confirm: true") }],
  });
  expect(puts()).toHaveLength(0);

  const confirmed = await call("update_time_entries", {
    entries: [{ id: "e1", start: "00:30", confirm: true }],
  });
  expect(confirmed.structuredContent).toMatchObject({ updated: [{ id: "e1", hours: 24.5 }] });
  expect(puts()).toHaveLength(1);
});

test.each([
  ["an empty project", { project: "" }],
  ["an empty task", { task: "" }],
])("update_time_entries rejects %s before calling Clockify", async (_, bad) => {
  const r = await call("update_time_entries", { entries: [{ id: "e1", ...bad }] });
  expect(r.isError).toBe(true);
  expect(calls).toHaveLength(0);
});

const deletes = () =>
  calls
    .filter((c) => c.method === "DELETE")
    .map((c) => c.query.get("time-entry-ids") ?? c.path.split("/").pop());

test("delete_time_entries deletes every id in one bulk request", async () => {
  const r = await call("delete_time_entries", { ids: ["a1", "b2", "c3"] });
  expect(r.structuredContent).toEqual({ deleted: ["a1", "b2", "c3"], failed: [] });
  expect(text(r)).toBe("Deleted 3, failed 0");
  expect(deletes()).toEqual(["a1,b2,c3"]);
});

test("delete_time_entries falls back to one at a time when the bulk request fails", async () => {
  const r = await call("delete_time_entries", { ids: ["a1", "missing", "b2"] });
  expect(r.structuredContent).toEqual({
    deleted: ["a1", "b2"],
    failed: [{ id: "missing", error: expect.stringContaining("404") }],
  });
  expect(text(r)).toMatch(/^FAILED missing: .*404.*\nDeleted 2, failed 1$/);
  expect(deletes()).toEqual(["a1,missing,b2", "a1", "missing", "b2"]);
});

test("delete_time_entries does not retry one at a time when the bulk request fails for another reason", async () => {
  const r = await call("delete_time_entries", { ids: ["a1", "outage"] });
  expect(r.isError).toBe(true);
  expect(text(r)).toContain("503");
  expect(deletes()).toEqual(["a1,outage"]);
});

test("a missing API key comes back as a tool error, not a crash", async () => {
  await client.close();
  await connect(undefined);
  const r = await call("delete_time_entries", { ids: ["a1"] });
  expect(r.isError).toBe(true);
  expect(text(r)).toContain("CLOCKIFY_API_KEY is not set");
  expect(calls).toHaveLength(0);
});

test("read-only mode offers only the read-only tools, and none of them names a tool it leaves out", async () => {
  const every = (await client.listTools()).tools.map((t) => t.name);
  await client.close();
  await connect("test-key", true);
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name)).toEqual(["list_projects", "list_time_entries"]);
  const left = every.filter((name) => !tools.some((t) => t.name === name));
  for (const name of left) expect(JSON.stringify(tools)).not.toContain(name);
});

test("read-only mode drops from each description only the sentence naming a write tool", async () => {
  const descriptions = async () =>
    Object.fromEntries((await client.listTools()).tools.map((t) => [t.name, t.description]));
  const full = await descriptions();
  await client.close();
  await connect("test-key", true);
  const readOnly = await descriptions();
  expect(full.list_projects).toBe(`${readOnly.list_projects} Pass the id as log_time's project.`);
  expect(full.list_time_entries).toBe(
    `${readOnly.list_time_entries} Returns entry ids for update_time_entries and delete_time_entries.`,
  );
});

test("read-only mode still answers its tools", async () => {
  await client.close();
  await connect("test-key", true);
  const r = await call("list_time_entries", { from: "2026-03-02", to: "2026-03-02" });
  expect(r.isError).toBeFalsy();
  expect(text(r)).toContain("No entries.");
});

test("CLOCKIFY_READ_ONLY takes only 1, true, 0 or false, and is off when unset", () => {
  for (const on of ["1", "true", "TRUE", " true "]) expect(readOnlyFlag(on)).toBe(true);
  for (const off of [undefined, "0", "false"]) expect(readOnlyFlag(off)).toBe(false);
  for (const bad of ["yes", "", " "])
    expect(() => readOnlyFlag(bad)).toThrow(
      `CLOCKIFY_READ_ONLY must be 1 or true, 0 or false: got "${bad}"`,
    );
});

test("log_time refuses to guess a time zone the profile does not have", async () => {
  user = { ...USER, settings: {} };
  const r = await call("log_time", { entries: [valid] });
  expect(r.isError).toBe(true);
  expect(text(r)).toContain("No time zone on your Clockify profile");
  expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
});

const names = (r: Awaited<ReturnType<typeof call>>) =>
  (r.structuredContent as { projects: { name: string }[] }).projects.map((p) => p.name);

test("list_projects shows what changed in Clockify since the last call", async () => {
  await call("list_projects");
  projects = [...PROJECTS.filter((p) => p.id !== "p1"), { id: "p5", name: "OpenErga" }];

  const listed = names(await call("list_projects"));
  expect(listed).toContain("OpenErga");
  expect(listed).not.toContain("Acme");
});

test("log_time picks a project created since the last call over an older partial match", async () => {
  projects = [...PROJECTS, { id: "p5", name: "OpenErga" }];
  await call("log_time", { entries: [{ ...valid, project: "erga" }] });
  projects = [...projects, { id: "p6", name: "Erga" }];

  const r = await call("log_time", {
    entries: [{ ...valid, project: "erga", date: "2026-08-19" }],
  });
  expect(r.structuredContent).toMatchObject({ created: [{ project: "Erga" }], failed: [] });
});

test("log_time and update_time_entries find a task created since the last call", async () => {
  await call("log_time", { entries: [{ ...valid, task: "design" }] });
  projectTasks = { p1: [...TASKS.p1, { id: "t2", name: "Review" }] };

  const logged = await call("log_time", {
    entries: [{ ...valid, date: "2026-08-19", task: "review" }],
  });
  expect(logged.structuredContent).toMatchObject({ failed: [] });

  projectTasks = { p1: [...projectTasks.p1, { id: "t3", name: "Deploy" }] };
  const updated = await call("update_time_entries", { entries: [{ id: "te1", task: "deploy" }] });
  expect(updated.structuredContent).toMatchObject({ failed: [] });
});

test("log_time loads projects and tasks once per call, however many entries name them", async () => {
  await call("log_time", {
    entries: [
      { ...valid, task: "design" },
      { ...valid, task: "design", date: "2026-08-19" },
    ],
  });
  const firstPages = calls.filter((c) => c.query.get("page") === "1").map((c) => c.path);
  expect(firstPages.filter((p) => p.endsWith("/projects"))).toHaveLength(1);
  expect(firstPages.filter((p) => p.endsWith("/tasks"))).toHaveLength(1);
});
