---
description: A service, route, event or error of the daemon, and how to build one
paths:
  - apps/daemon/src/app.ts
  - apps/daemon/src/core.ts
  - apps/daemon/src/emit.ts
  - apps/daemon/src/http/routes.ts
  - packages/contracts/src/errors.ts
symbols:
  - mergeHandlers
  - needProject
---
# Daemon

- A service is a function `createX(core, …)` that gets what it needs from `apps/daemon/src/app.ts`. It never creates another service - the order of starting and stopping is decided in one place.
- Time and ids come from `core.clock` and `core.newId` - tests set them. `Date.now()` only to limit how long something real may take, as in `apps/daemon/src/projects/cloning.ts`.
- What starts something adds its stop to `undo` in `startApp` right after it - a start that fails half way has to clean up too.
- Change and event belong in the same `store.tx`, and the view for the event is read after the change, with the helpers in `apps/daemon/src/emit.ts` - otherwise a page shows something the database doesn't say.
- `store.tx` is synchronous. Wait for files, Git or programs before it, and read again inside it what may have changed meanwhile.
- Look records up with `need` and `needProject` - a removed project must look as if it didn't exist.
- An expected failure is an `OrcError` with a code of `ERROR_STATUS` - anything else reaches the page as `internal`, without its message.
- Log errors with `describeError` and `core.log`, which redacts. Not with `console`.

## A new route

1. Schema and entry in `packages/contracts/src/http.ts`, with who may call it. `local` when it may only come from this computer.
2. Handler in the service it belongs to, in its `handlers`. A route with two handlers stops the start.
3. Call in `apps/web/src/services`.

A new event goes into `packages/contracts/src/events.ts`, and into the hooks of `apps/web` that keep its data.
