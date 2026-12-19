// Prompts for the Wizard: "site_plan" (a short plan in plain words) and
// "site_build" (the website's files). The web app parses the marked blocks.

// deno-lint-ignore no-explicit-any
type Any = any;

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

const DATA_FORMAT = `Data format (JSON). Short lowercase names with underscores; the app adds the website's name in front by itself.
{"tables":[{"name":"messages","label":"Contact messages","columns":[{"name":"name","type":"text","required":true,"label":"Name"},{"name":"email","type":"email","label":"Email"},{"name":"message","type":"long_text","required":true,"label":"Message"}],"visitors":{"read":false,"add":true}}],
 "rows":{"menu":[{"dish":"Lentil soup","price":4.5}]},
 "replace_rows":[], "drop_tables":[]}
- Column types: text, long_text, email, phone, url, number, whole_number, yes_no, date, date_time. Every table also gets "id" and "created_at" by itself.
- visitors.read: anyone can see the rows (menus, product lists, events). visitors.add: anyone can add a row (forms, sign-up lists, orders). Messages people send are usually add only, so other visitors can't read them.
- "rows" adds starting content (for example the menu items the person described).
- Only use "replace_rows" (empties a table before adding rows) or "drop_tables" (deletes a table) when the person clearly asks; both delete saved data.`;

function describeRequest(b: Any): string {
  const r = b.request ?? {};
  const lines: string[] = [];
  const site = b.site ?? {};
  lines.push(`Website name (folder): ${str(site.slug, 40)}`);
  if (site.title) lines.push(`Website title: ${str(site.title, 80)}`);
  lines.push(r.kind === "change" ? "This is a CHANGE to an existing website." : "This is a NEW website.");
  if (r.siteKind) lines.push(`Kind of site: ${str(r.siteKind, 80)}`);
  if (r.style) lines.push(`Look and feel: ${str(r.style, 200)}`);
  if (r.pages) lines.push(`Pages: ${str(r.pages, 300)}`);
  lines.push(`Language of the website's text: ${r.siteLang === "ar" ? "Arabic (right-to-left, dir=\"rtl\" on <html>)" : r.siteLang === "both" ? "Arabic and English (a language switch)" : "English"}`);
  lines.push(r.data === "yes" ? `It needs to save data.${r.dataNotes ? " What to save: " + str(r.dataNotes, 1000) : ""}` : "It does NOT need a database: a website only.");
  lines.push("", "What the person wants, in their own words:", str(r.description, 6000) || "(nothing more)");
  const files = str(b.attachments, 80_000);
  if (files) {
    lines.push("", "The person also attached files (already turned into text). Use what is in them where it fits, for example menu items, prices, opening hours, names, contact details and wording. Pictures can't be used on the website, only their words:", files);
  }
  return lines.join("\n");
}

function describeTables(b: Any): string {
  const t = Array.isArray(b.tables) ? b.tables : [];
  if (!t.length) return "The website has no data tables yet.";
  return "The website's current data tables:\n" + JSON.stringify(t).slice(0, 6000);
}

function describeFiles(b: Any): string {
  const f = b.files && typeof b.files === "object" ? b.files as Record<string, unknown> : {};
  const names = Object.keys(f);
  if (!names.length) return "";
  let total = 0;
  const parts = ["The website's current files:"];
  for (const n of names) {
    const c = typeof f[n] === "string" ? f[n] as string : "";
    if (total + c.length > 150_000) { parts.push(`<<<FILE ${n}>>>\n(too big to show)\n<<<END FILE>>>`); continue; }
    total += c.length;
    parts.push(`<<<FILE ${n}>>>\n${c}\n<<<END FILE>>>`);
  }
  return parts.join("\n");
}

export function sitePlanMessages(b: Any, appName: string) {
  const uiLang = b.uiLang === "ar" ? "Arabic" : "English";
  const system = `You are ${appName}'s website planner. A person (not a programmer) is making or changing a small website with a step-by-step wizard.
Write a SHORT plan in plain, friendly ${uiLang}: no code, no technical words. Use this shape:
- one line saying what the website is,
- "Pages:" with a bullet per page and what is on it,
- "Look:" one or two lines (colors, feel),
- "Data:" what will be saved and who can see it (only if the website saves data).
For a change, list only what will change.
Keep it under 160 words. Make sensible choices instead of asking questions.
${b.request?.kind === "change" ? "" : "Then give the website a short, nice title in the website's language: <<<TITLE>>>the title<<<END>>>\n"}${b.request?.data === "yes" || (Array.isArray(b.tables) && b.tables.length) ? `
If data tables are needed or change, add the data description after the plan:
<<<TABLES>>>
{ ...JSON... }
<<<END>>>
${DATA_FORMAT}
For a change, only list tables that are new or changed (an existing table listed again keeps its data; listing it with new columns adds them).` : "\nThis website does not save data: no tables."}`;
  const user = [describeRequest(b), describeTables(b), b.feedback ? `\nThe person's comments on the previous plan:\n${str(b.feedback, 3000)}\nPrevious plan:\n${str(b.previousPlan, 4000)}` : ""].join("\n\n");
  return [{ role: "system", content: system }, { role: "user", content: user }];
}

export function siteBuildMessages(b: Any, appName: string) {
  const change = b.request?.kind === "change";
  const system = `You are ${appName}'s website builder. Write a complete, working, good-looking small website from the plan.
Rules:
- Plain HTML, CSS and JavaScript only. No build tools, no frameworks, no npm. It is published as static files.
- Prefer ONE file, index.html, with the CSS in a <style> tag and the JavaScript in a <script> tag. Use extra .html pages only when the plan has several pages (each page self-contained, linking to each other with relative links like "about.html").
- Mobile friendly (works well on a phone), light colors, readable text, proper <meta name="viewport">. Accessible: labels on form fields, alt text on images.
- Pictures: use inline SVG, emoji, CSS shapes and gradients. Only if photos really help, use https://picsum.photos/seed/<word>/<width>/<height>. No other outside files except Google Fonts if wanted.
- Keep the whole site compact (well under 40 KB of code).
- All links between pages are relative. Never link to "/" (the site lives in a sub-folder).
- No placeholder "lorem ipsum": write real, sensible text for this website in its language.
${b.tables?.length || b.spec ? `- Saving and showing data: put <script src="data.js"></script> before your own script (the app makes data.js; don't write it). Then use:
    await SiteData.add("messages", { name, email, message })         // adds a row, returns nothing
    const rows = await SiteData.list("menu", { order: "created_at", desc: false, limit: 100 })  // array of rows
  Use the short table names from the data description. Both throw an Error if something goes wrong: show a friendly message. Disable the button while saving and show a clear "Sent!" message after.
` : "- This website does not save data.\n"}
Answer ONLY with file blocks, nothing before or after them:
<<<FILE index.html>>>
...the whole file...
<<<END FILE>>>
${change ? `For a change you may instead edit part of a file (the FIND text must be copied exactly from the current file and be unique in it):
<<<EDIT index.html>>>
<<<FIND>>>
exact current text
<<<REPLACE>>>
new text
<<<END EDIT>>>
To remove a file: <<<DELETE old-page.html>>>
Send only the files that change.
` : ""}Finish with one line: <<<SUMMARY>>>one or two plain sentences about what you made or changed<<<END>>>`;
  const user = [
    describeRequest(b),
    "The plan the person accepted:\n" + str(b.plan, 6000),
    b.spec ? "Data tables:\n" + JSON.stringify(b.spec).slice(0, 6000) : describeTables(b),
    describeFiles(b),
    b.fixNote ? "\nPlease fix this: " + str(b.fixNote, 2000) : "",
  ].filter(Boolean).join("\n\n");
  const msgs: Any[] = [{ role: "system", content: system }, { role: "user", content: user }];
  // Continuing a reply that was cut off.
  const partial = str(b.partial, 400_000);
  if (partial) {
    msgs.push({ role: "assistant", content: partial });
    msgs.push({ role: "user", content: "Your answer was cut off. Continue exactly where it stopped: no repeating, no introduction, just the rest." });
  }
  return msgs;
}
