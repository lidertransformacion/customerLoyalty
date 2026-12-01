#!/usr/bin/env node
// Checks, before a release, that the application secret has every key the
// task definition injects. A missing key makes the task fail to start with a
// message that is easy to misread, so it is caught here instead.
//
//   <secret JSON on stdin> | node check-secret.mjs
//
// Prints problems by key NAME only. Never prints a value.

import { readFileSync } from "node:fs";

const required = (process.env.REQUIRED_KEYS ?? "").split(",").map((k) => k.trim()).filter(Boolean);
// Keys the task injects whose value may be empty (schema 6: ANTHROPIC_API_KEY, empty = rules only).
// They must still exist: ECS does not start a task whose secret key is missing.
const optional = (process.env.OPTIONAL_KEYS ?? "").split(",").map((k) => k.trim()).filter(Boolean);
const caPath = process.env.RDS_CA_PATH ?? "";

let secret;
try {
  secret = JSON.parse(readFileSync(0, "utf8"));
} catch {
  console.log("el secreto no es JSON válido");
  process.exit(1);
}

const problems = [];
for (const key of required) {
  if (typeof secret?.[key] !== "string" || secret[key] === "") problems.push(`falta la llave ${key}`);
}
for (const key of optional) {
  if (typeof secret?.[key] !== "string") problems.push(`falta la llave ${key} (puede ir vacía; corre infra/bootstrap-db.sh o merge-secret.mjs para agregarla)`);
}
// DATABASE_URL: the owner (migrations); API_DATABASE_URL: the service (schema 3)
for (const key of ["DATABASE_URL", "API_DATABASE_URL"]) {
  if (typeof secret?.[key] !== "string" || !caPath) continue;
  let params = null;
  try {
    params = new URL(secret[key]).searchParams;
  } catch {
    problems.push(`${key} no es una URL válida`);
  }
  if (params && params.get("sslmode") !== "verify-full") problems.push(`${key} no lleva sslmode=verify-full`);
  if (params && params.get("sslrootcert") !== caPath) {
    problems.push(`el sslrootcert de ${key} no es ${caPath} (RDS_CA_PATH); el contenedor no encontraría el certificado`);
  }
}
if (typeof secret?.DATABASE_URL === "string" && typeof secret?.API_DATABASE_URL === "string") {
  try {
    if (new URL(secret.DATABASE_URL).username === new URL(secret.API_DATABASE_URL).username) {
      problems.push("API_DATABASE_URL usa el mismo usuario que DATABASE_URL: el servicio no debe ser dueño de las tablas");
    }
  } catch {
    // already reported above
  }
}
for (const p of problems) console.log(p);
process.exit(problems.length ? 1 : 0);
