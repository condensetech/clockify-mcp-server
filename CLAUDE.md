## How to work here

Follow @CONTRIBUTING.md. On top of it:

- A change is done when `bun test`, `bun run typecheck` and `bun run fix` all pass.
- Use the glossary's terms in conversation too, not only in code and tool text: @GLOSSARY.md
- `src/server.test.ts` stubs `fetch` with a fake Clockify. The user is in Europe/Rome, and
  filler pushes projects and tasks past `PAGE_SIZE`, so every lookup has to page.
- Clockify's API reference is https://docs.clockify.me, a single page. Before changing a
  call, search it for the endpoint (e.g. `curl -sL https://docs.clockify.me | grep …`).
  Where the live API behaves differently, write a comment next to the code that relies on
  it and cover it with a test in the fake Clockify.
