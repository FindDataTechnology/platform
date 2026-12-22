// Generate standalone DDL SQL for review: schemas + tables (FTS virtual/shadow excluded).
import fs from 'node:fs';
import { buildPlan, ddlFor, qualified } from './lib/model.js';

const { plan } = buildPlan(new URL('./reports-data/inventory.json', import.meta.url).pathname);
const schemas = [...new Set(plan.map((p) => p.schema))].sort();
const out = [];
out.push('-- Platform SQLite -> shared PG DDL (role=platform, db=platform). Auto-generated; do not edit by hand.');
out.push('-- FTS5 virtual tables and their shadow tables are intentionally not migrated.');
out.push('');
for (const s of schemas) {
  out.push(`DROP SCHEMA IF EXISTS "${s}" CASCADE;`);
  out.push(`CREATE SCHEMA "${s}" AUTHORIZATION platform;`);
}
out.push('');
for (const p of plan) {
  out.push(`-- ${p.rel}`);
  for (const t of p.tables) out.push(ddlFor(p.schema, t) + ';');
  out.push('');
}
fs.writeFileSync(new URL('./reports-data/ddl.sql', import.meta.url), out.join('\n'));
console.log(`schemas=${schemas.length} tables=${plan.reduce((n, p) => n + p.tables.length, 0)} -> reports-data/ddl.sql`);
