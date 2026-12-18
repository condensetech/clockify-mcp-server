#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createServer, readOnlyFlag } from "./server.ts";

try {
  const readOnly = readOnlyFlag(process.env.CLOCKIFY_READ_ONLY);
  await createServer({
    apiKey: process.env.CLOCKIFY_API_KEY,
    apiBase: process.env.CLOCKIFY_API_BASE || undefined,
    readOnly,
  }).connect(new StdioServerTransport());
  console.error(`clockify mcp server ready${readOnly ? " (read-only)" : ""}`);
} catch (e) {
  // Uncaught, Node would print the throwing line, which in the bundle is all of the minified code.
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
