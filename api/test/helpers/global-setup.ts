import { dropLeftoverTestDatabases, ensureTestServiceRole } from "./db";

/** Runs once before any test file: fail early and clearly if the database is not up; make the service login. */
export default async function setup(): Promise<void> {
  await dropLeftoverTestDatabases();
  await ensureTestServiceRole();
}
