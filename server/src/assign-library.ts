import "dotenv/config";
import { assignLibrary, initializeDatabase, pool } from "./database.js";

try {
  const email = process.argv[2];
  if (!email)
    throw new Error("Utilisation : npm run db:assign -- adresse@example.com");
  await initializeDatabase();
  await assignLibrary(email);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
