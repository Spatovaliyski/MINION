---
description: How a database migration, table, column or query of the store is written
paths:
  - packages/db/src/migrations.ts
  - packages/db/src/tables.ts
  - packages/db/src/sql.ts
symbols:
  - Migration
  - defineTable
---
# Database

- SQL stays in `packages/db`. Others use `Reader` and `Writer` of `packages/contracts/src/store.ts`.
- A migration on `main` never changes. Add one with the next number at the end of `migrations` - the owner's database has run the old one already.
- Tables are `STRICT`, with `CHECK` for closed lists - a wrong value fails when it is written, not later in a view.
- A new column goes into the migration, the record in `packages/contracts/src/store.ts`, and its table in `packages/db/src/tables.ts`. JSON and yes/no columns are named there.
- What is only ever read as a whole is JSON text. What a query looks for gets a column.
- Rebuilding a table drops it. `migrate` switches foreign keys off meanwhile and checks them before each commit: don't do that yourself.
- A migration that moves data gets a test that starts from the older version, as `packages/db/src/__tests__/model-migration.test.ts` does.
- An older MINION refuses a newer database (`migrate`) - so a released migration can't be taken back.
