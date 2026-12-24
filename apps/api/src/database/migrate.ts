import { config as loadEnv } from "dotenv";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { resolve } from "node:path";
import { Pool } from "pg";

loadEnv({ path: resolve(__dirname, "../../../.env") });

async function migrate(): Promise<void> {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(731905120)");
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    const folder = join(__dirname, "migrations");
    const files = (await readdir(folder))
      .filter((name) => name.endsWith(".sql"))
      .sort();
    for (const name of files) {
      const prior = await client.query(
        "SELECT 1 FROM schema_migrations WHERE name = $1",
        [name],
      );
      if (prior.rowCount) continue;
      const sql = await readFile(join(folder, name), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [
          name,
        ]);
        await client.query("COMMIT");
        process.stdout.write(`Applied ${name}\n`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(731905120)");
    client.release();
    await pool.end();
  }
}

void migrate().catch((error: unknown) => {
  process.stderr.write(
    `Migration failed: ${error instanceof Error ? error.message : "unknown error"}\n`,
  );
  process.exitCode = 1;
});
