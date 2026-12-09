import { SQLITE_MIGRATIONS } from "@earendil-works/pi-durable/storage/sqlite"

import type { DurableObjectState } from "cloudflare:workers"

// Pi 1.2 used schema version 1 without a prefix. Pi's first migration is
// immutable and supplies the index definitions for that schema, including the
// partial index on entries. The SDK opens the prefixed schema and upgrades it.
const legacySchema = SQLITE_MIGRATIONS[0].statements
const tableNames = [
  "durable_schema",
  ...legacySchema.flatMap((sql) => /^CREATE TABLE (\w+)/.exec(sql)?.[1] ?? []),
]
const indexDefinitions = legacySchema.flatMap((sql) => {
  const index = /^CREATE INDEX (\w+)\s+ON\s+(\w+)/.exec(sql)
  if (!index) return []
  const [, name, table] = index
  return [
    {
      name,
      sql:
        "CREATE INDEX pi_" +
        name +
        " ON pi_" +
        table +
        sql.slice(index[0].length),
    },
  ]
})

export async function migratePiStorage(ctx: DurableObjectState): Promise<void> {
  const { storage } = ctx
  const names = new Set(
    storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table'")
      .toArray()
      .map((row) => row.name)
  )
  const legacyCount = tableNames.filter((name) => names.has(name)).length
  const prefixedCount = tableNames.filter((name) =>
    names.has("pi_" + name)
  ).length
  if (
    legacyCount === 0 &&
    (prefixedCount === 0 || prefixedCount === tableNames.length)
  )
    return
  if (legacyCount !== tableNames.length || prefixedCount !== 0) {
    throw new Error("Pi storage contains incomplete or conflicting schemas")
  }
  const versions = storage.sql
    .exec("SELECT version FROM durable_schema")
    .toArray()
  if (versions.length !== 1 || versions[0].version !== 1) {
    throw new Error("Unsupported unprefixed Pi storage schema")
  }
  const bookmark = await storage.getCurrentBookmark()
  console.info("Migrating Pi 1.2 storage", {
    objectId: ctx.id.toString(),
    bookmark,
  })
  storage.transactionSync(() => {
    for (const name of tableNames) {
      storage.sql.exec("ALTER TABLE " + name + " RENAME TO pi_" + name)
    }
    for (const index of indexDefinitions) {
      storage.sql.exec("DROP INDEX " + index.name)
      storage.sql.exec(index.sql)
    }
  })
}
