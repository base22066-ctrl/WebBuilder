// Website data tables: the AI describes them in a small, safe format and this
// file turns that into SQL. The AI never writes SQL itself, so it can only make
// tables that start with the website's own name, with fixed safe access rules.
//
// Format (from the AI's plan):
// {
//   "tables": [{ "name": "messages", "label": "Contact messages",
//                "columns": [{ "name": "email", "type": "email", "required": true }],
//                "visitors": { "read": false, "add": true } }],
//   "rows": { "menu": [{ "dish": "Soup", "price": 4.5 }] },   // rows to add
//   "replace_rows": ["menu"],                                  // empty these first (asks first)
//   "drop_tables": ["old_list"]                                // delete tables (asks first)
// }

export class SpecError extends Error {}

export const COLUMN_TYPES: Record<string, string> = {
  text: "text",
  long_text: "text",
  email: "text",
  phone: "text",
  url: "text",
  number: "numeric",
  whole_number: "bigint",
  yes_no: "boolean",
  date: "date",
  date_time: "timestamptz",
};
const TEXTY = new Set(["text", "long_text", "email", "phone", "url"]);

// The app's own tables: never touched by website changes.
export const RESERVED_TABLES = new Set([
  "profiles", "conversations", "messages", "connections", "connection_tokens", "tool_runs", "sites",
]);

const NAME = /^[a-z][a-z0-9_]{0,39}$/;

export type Column = { name: string; type: string; required?: boolean; label?: string };
export type Table = { name: string; label?: string; columns: Column[]; visitors: { read: boolean; add: boolean } };
export type Spec = {
  tables: Table[];
  rows: Record<string, Record<string, unknown>[]>;
  replace_rows: string[];
  drop_tables: string[];
};

export const prefixFor = (slug: string) => slug.replace(/-/g, "_") + "_";
export const fullName = (slug: string, table: string) => prefixFor(slug) + table;

// deno-lint-ignore no-explicit-any
export function cleanSpec(raw: any): Spec {
  const spec: Spec = { tables: [], rows: {}, replace_rows: [], drop_tables: [] };
  if (!raw || typeof raw !== "object") return spec;
  const tables = Array.isArray(raw.tables) ? raw.tables : [];
  if (tables.length > 10) throw new SpecError("A website can have at most 10 tables.");
  for (const t of tables) {
    const name = String(t?.name ?? "").toLowerCase();
    if (!NAME.test(name)) throw new SpecError(`"${name}" is not a usable table name.`);
    if (spec.tables.some((x) => x.name === name)) throw new SpecError(`The table "${name}" is listed twice.`);
    const cols: Column[] = [];
    for (const c of Array.isArray(t.columns) ? t.columns : []) {
      const cn = String(c?.name ?? "").toLowerCase();
      if (!NAME.test(cn) || cn === "id" || cn === "created_at") throw new SpecError(`"${cn}" is not a usable column name in ${name}.`);
      if (cols.some((x) => x.name === cn)) continue;
      const type = String(c?.type ?? "text");
      if (!COLUMN_TYPES[type]) throw new SpecError(`Unknown column type "${type}" in ${name}.`);
      cols.push({ name: cn, type, required: !!c.required, label: typeof c.label === "string" ? c.label.slice(0, 60) : undefined });
    }
    if (!cols.length) throw new SpecError(`The table "${name}" has no columns.`);
    if (cols.length > 30) throw new SpecError(`The table "${name}" has too many columns.`);
    spec.tables.push({
      name,
      label: typeof t.label === "string" ? t.label.slice(0, 80) : undefined,
      columns: cols,
      visitors: { read: !!t.visitors?.read, add: !!t.visitors?.add },
    });
  }
  if (raw.rows && typeof raw.rows === "object") {
    for (const [tn, list] of Object.entries(raw.rows)) {
      if (!Array.isArray(list) || !list.length) continue;
      if (list.length > 200) throw new SpecError(`Too many rows for ${tn} (200 at most at a time).`);
      spec.rows[tn.toLowerCase()] = list.filter((r) => r && typeof r === "object" && !Array.isArray(r)) as Record<string, unknown>[];
    }
  }
  for (const key of ["replace_rows", "drop_tables"] as const) {
    if (Array.isArray(raw[key])) spec[key] = raw[key].map((x: unknown) => String(x).toLowerCase()).filter((x: string) => NAME.test(x));
  }
  return spec;
}

const q = (id: string) => `"${id}"`; // ids are checked against NAME first, so plain quoting is safe

// What exists today: the site's own tables (from the sites table) and every
// table in the public schema (to refuse names that belong to someone else).
export type Existing = {
  mine: Table[];                     // this website's current tables
  othersFull: Set<string>;           // full names used by other websites
  dbTables: Set<string>;             // every table in the public schema
  dbColumns: Map<string, Set<string>>; // full name -> columns (for this site's tables)
};

export type PlanLine = { text: string; danger?: boolean };

// Checks the spec against what exists and returns the SQL plus plain-language lines.
export function planChanges(slug: string, spec: Spec, ex: Existing): {
  sql: string[]; lines: PlanLine[]; dangerous: boolean; tables: Table[];
  inserts: { table: string; rows: Record<string, unknown>[]; columns: string[] }[];
} {
  const sql: string[] = [];
  const lines: PlanLine[] = [];
  let dangerous = false;
  const mine = new Map(ex.mine.map((t) => [t.name, t]));
  const result = new Map(mine);

  for (const t of spec.tables) {
    const full = fullName(slug, t.name);
    if (full.length > 63) throw new SpecError(`The table name "${t.name}" is too long.`);
    if (RESERVED_TABLES.has(full) || ex.othersFull.has(full)) throw new SpecError(`The table name "${full}" is already used by something else.`);
    const isNew = !mine.has(t.name);
    if (isNew && ex.dbTables.has(full)) throw new SpecError(`A table called "${full}" already exists and doesn't belong to this website.`);
    const label = t.label || t.name;
    const colsText = t.columns.map((c) => c.label || c.name).join(", ");
    if (isNew) {
      const defs = [
        `id bigint generated always as identity primary key`,
        `created_at timestamptz not null default now()`,
        ...t.columns.map((c) => colDef(c, true)),
      ];
      sql.push(`create table if not exists public.${q(full)} (\n  ${defs.join(",\n  ")}\n)`);
      lines.push({ text: `New table: ${label} (${colsText})` });
    } else {
      const have = ex.dbColumns.get(full) ?? new Set(mine.get(t.name)!.columns.map((c) => c.name));
      const added = t.columns.filter((c) => !have.has(c.name));
      for (const c of added) sql.push(`alter table public.${q(full)} add column if not exists ${colDef(c, false)}`);
      if (added.length) lines.push({ text: `${label}: new columns ${added.map((c) => c.label || c.name).join(", ")}` });
      // keep columns that already exist but are no longer listed (nothing is deleted)
      const keep = mine.get(t.name)!.columns.filter((c) => !t.columns.some((x) => x.name === c.name));
      t.columns.push(...keep);
      const before = mine.get(t.name)!.visitors;
      if (before.read !== t.visitors.read || before.add !== t.visitors.add) lines.push({ text: `${label}: ${accessText(t.visitors)}` });
    }
    sql.push(...accessSql(full, t.visitors));
    if (isNew) lines[lines.length - 1].text += ` · ${accessText(t.visitors)}`;
    result.set(t.name, t);
  }

  for (const name of spec.drop_tables) {
    if (!mine.has(name)) continue;
    sql.push(`drop table if exists public.${q(fullName(slug, name))}`);
    lines.push({ text: `Delete the table ${mine.get(name)!.label || name} and everything saved in it`, danger: true });
    dangerous = true;
    result.delete(name);
  }
  for (const name of spec.replace_rows) {
    if (!result.has(name) || !mine.has(name)) continue;
    sql.push(`delete from public.${q(fullName(slug, name))}`);
    lines.push({ text: `Empty ${mine.get(name)!.label || name} before adding the new rows`, danger: true });
    dangerous = true;
  }

  const inserts: { table: string; rows: Record<string, unknown>[]; columns: string[] }[] = [];
  for (const [name, rows] of Object.entries(spec.rows)) {
    const t = result.get(name);
    if (!t) throw new SpecError(`Rows were given for "${name}", which is not one of this website's tables.`);
    const allowed = new Set(t.columns.map((c) => c.name));
    const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((c) => allowed.has(c));
    if (!columns.length) continue;
    const clean = rows.map((r) => Object.fromEntries(columns.map((c) => [c, normalizeValue(r[c])])));
    inserts.push({ table: fullName(slug, name), rows: clean, columns });
    lines.push({ text: `Add ${clean.length} row${clean.length === 1 ? "" : "s"} to ${t.label || name}` });
  }
  return { sql, lines, dangerous, tables: [...result.values()], inserts };
}

function normalizeValue(v: unknown): unknown {
  if (v === undefined) return null;
  if (v !== null && typeof v === "object") return JSON.stringify(v);
  return v;
}

function colDef(c: Column, isNew: boolean): string {
  let d = `${q(c.name)} ${COLUMN_TYPES[c.type]}`;
  // "required" only on new tables: an existing table may already have rows.
  if (c.required && isNew) d += " not null";
  if (TEXTY.has(c.type)) d += ` check (char_length(${q(c.name)}) <= ${c.type === "long_text" ? 10000 : 1000})`;
  return d;
}

function accessText(v: { read: boolean; add: boolean }): string {
  if (v.read && v.add) return "visitors can see and add entries";
  if (v.read) return "visitors can see it";
  if (v.add) return "visitors can send entries (only you can see them)";
  return "private (only you can see it, in Supabase)";
}

function accessSql(full: string, v: { read: boolean; add: boolean }): string[] {
  const t = `public.${q(full)}`;
  const out = [
    `alter table ${t} enable row level security`,
    `revoke all on ${t} from anon, authenticated`,
    `grant select, insert, update, delete on ${t} to service_role`,
    `drop policy if exists "visitors read" on ${t}`,
    `drop policy if exists "visitors add" on ${t}`,
  ];
  if (v.read) {
    out.push(`grant select on ${t} to anon, authenticated`);
    out.push(`create policy "visitors read" on ${t} for select to anon, authenticated using (true)`);
  }
  if (v.add) {
    out.push(`grant insert on ${t} to anon, authenticated`);
    out.push(`create policy "visitors add" on ${t} for insert to anon, authenticated with check (true)`);
  }
  return out;
}
