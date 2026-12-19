# Sage

A calm, personal AI app for phone and desktop whose main job is the **Website Wizard**:
describe a website in plain words, look at it, press **Publish**, and get a live link.
It also keeps a normal chat. You sign in with a username and PIN,
chats are saved in your own Supabase project, and replies stream in live from DeepSeek
(or any OpenAI-compatible AI). The AI key stays on the server, never in the browser.

- **Website Wizard** (owner only): step by step, make a new website or change one you
  made. Every website is a folder in one `Projects` repo on your GitHub, published by
  GitHub Pages at `https://<you>.github.io/Projects/<name>/`, with a front page listing them
  all. Websites that save things (forms, sign-ups, menus) get their own tables in this same
  Supabase project. See [Website Wizard](#website-wizard).
- English and Arabic app language (the **ع / EN** button), with a right-to-left layout
- Live replies, word by word, with a **Stop** button
- **Attach files** in the chat and in the Website Wizard: PDF, Word, Excel, PowerPoint, text and
  photos. They are read into text in the browser (photos and scanned PDFs with OCR, English and
  Arabic), because the AI reads text only. Tap a file to see exactly what was read.
- Markdown: headings, lists, tables, code blocks with **Copy**
- Copy, Retry, thumbs up / down on replies; edit a message you sent
- Chats get a short automatic title; rename, delete, and search them
- Settings: your name, how the AI should respond, Fast or Thinking model
- Arabic and English, with text direction picked automatically
- Feels like a phone app (no zoom, slide-in menu); side menu always visible on desktop
- **Work on your own projects:** each person can link their own GitHub and Supabase
  accounts. The AI reads code, commits on branches, opens pull requests, checks GitHub
  Actions, looks at tables and logs, changes the database and deploys functions. Every
  change waits for your **Approve**, with an exact preview first (see
  [Linking GitHub and Supabase](#linking-github-and-supabase)).

It's plain HTML, CSS and JavaScript (no build step), plus five Supabase Edge Functions.

```
web/                    the app (this is what gets published)
  config.js             your Supabase URL + public key (empty = demo mode)
supabase/
  migrations/           database tables and security rules
  functions/chat/       talks to the AI with your secret key
  functions/signup/     creates accounts (username + PIN)
  functions/connect/    links a person's own GitHub / Supabase accounts
  functions/tools/      the AI's GitHub and Supabase actions
  functions/sites/      the Website Wizard: publishes websites and their data tables
.github/workflows/      publish to GitHub Pages, deploy to Supabase
```

## Try it now (demo mode)

With `web/config.js` left empty, the app runs in **demo mode**: no sign in, chats
saved in your browser, sample replies. Serve the `web` folder with any static server:

```bash
cd web
python3 -m http.server 8080
# open http://localhost:8080
```

## Set it up for real

You need: a GitHub account, a Supabase account (free plan is fine), and a DeepSeek API key
from <https://platform.deepseek.com>.

### 1. Make a Supabase project

On <https://supabase.com>, create a new project. Write down:

- the **database password** you choose,
- the **project ref** (the id in `https://<ref>.supabase.co`),
- the **Project URL** and the **anon / publishable key** (Project Settings > API).

Also create an **access token**: Account (top right) > Access Tokens.

### 2. Put the code on GitHub

Create a new repository and push this folder to its `main` branch.

### 3. Add secrets and variables to the GitHub repo

In the repo: **Settings > Secrets and variables > Actions**.

| Kind | Name | Value |
|---|---|---|
| Secret | `SUPABASE_ACCESS_TOKEN` | the access token from step 1 |
| Secret | `DEEPSEEK_API_KEY` | your DeepSeek key |
| Secret | `SIGNUP_CODE` | *optional:* an invite code so others can make accounts |
| Variable | `SUPABASE_PROJECT_REF` | the project ref |
| Variable | `SUPABASE_URL` | `https://<ref>.supabase.co` |
| Variable | `SUPABASE_ANON_KEY` | the anon / publishable key (it is meant to be public) |
| Variable | `APP_NAME` | *optional:* a different name than Sage |
| Variable | `ALLOWED_ORIGINS` | *optional:* your site address, e.g. `https://you.github.io` |
| Secret | `TOKEN_ENCRYPTION_KEY` | *recommended:* a long random string; encrypts the GitHub / Supabase access people link |

For the **Connect with GitHub / Supabase** buttons, also add the values from
[Registering the sign-in apps](#registering-the-sign-in-apps-once) (optional: without
them, people can still link by pasting an access token).

Then turn on Pages: **Settings > Pages > Source: GitHub Actions**.

### 4. Run the workflows

Go to the **Actions** tab and run **Deploy Supabase**, then **Publish web app**
(they also run by themselves when you push changes to `supabase/` or `web/`).

- *Deploy Supabase* creates the tables, saves your secrets in Supabase and deploys
  the functions.
- *Publish web app* writes `config.js` from your variables and publishes the site.
  The address is shown in the run and under Settings > Pages.

### 5. Create your account

Open the site, tap **Create an account**, pick a username and a 4 to 8 digit PIN.
The **first account needs no invite code** (that's you). After that, new accounts need the
`SIGNUP_CODE` invite code; if you don't set one, sign up is closed.

**Recommended:** in Supabase go to **Authentication > Sign In / Providers** and turn off
**Allow new users to sign up**. The app's own sign-up still works (it creates accounts on
the server), and this blocks the public sign-up route entirely. Even without it, accounts
made that way can't use the app or the AI: only accounts created by the `signup` function
get a profile.

## Setting it up by hand (without GitHub Actions)

1. **Database:** in Supabase, open **SQL Editor**, paste the contents of
   `supabase/migrations/20261212000000_init.sql` and run it, then do the same with
   the other files in `supabase/migrations`, in name order.
2. **Functions:** with the [Supabase CLI](https://supabase.com/docs/guides/cli):
   ```bash
   supabase link --project-ref <ref>
   supabase secrets set DEEPSEEK_API_KEY=sk-... SIGNUP_CODE=your-code
   supabase functions deploy chat --no-verify-jwt
   supabase functions deploy signup --no-verify-jwt
   supabase functions deploy connect --no-verify-jwt
   supabase functions deploy tools --no-verify-jwt
   supabase functions deploy sites --no-verify-jwt
   ```
   (You can also add secrets in the dashboard: **Edge Functions > Secrets**.)
3. **App:** fill in `web/config.js` with your Project URL and anon / publishable key, then
   host the `web` folder anywhere static: GitHub Pages, Netlify, Cloudflare Pages, Vercel…

## Website Wizard

Only the owner (the first account) sees the Wizard. Set it up once:

1. On the GitHub account that should host your websites (it can be the same one that
   hosts Sage), open **Settings > Developer settings > Personal access tokens >
   Tokens (classic) > Generate new token (classic)**. Tick the **repo** scope, pick an
   expiry you like, and create it.
2. In the Sage repo, add it as the secret **`SITES_GITHUB_TOKEN`** (Settings > Secrets and
   variables > Actions). Never paste it into a chat. Optional: the variable `SITES_REPO`
   if you want a repo name other than `Projects`.
3. Run **Deploy Supabase** again.
4. In the app open **Website setup** and press **Set it up now**. It creates the `Projects`
   repo, turns on GitHub Pages and adds the front page. All four checks turn green.

Then press **Website Wizard**:

- **New website or change one** → **name** (this is the web address; it's checked as you
  type) → **describe it** with quick picks for kind, look and the website's language →
  **should it save anything?** (many websites don't need to) → **plan** in plain words →
  **build** with a live preview on phone or desktop size → **Publish** → live link.
- Nothing is published until you press **Publish**, which lists the address, the files and
  any data changes. Deleting saved data needs an extra red confirmation.
- **Download** gives the website as one HTML file (or a zip when it has several pages).
- **My websites** shows each website: open it, preview it, change it, download it, or go
  back to an earlier version. Everything is also listed in **Activity**.
- **Saved data:** tables are named after the website (e.g. `sunny_bakery_messages`). The
  AI describes tables in a fixed format and the server writes the SQL, so it can never touch
  the app's own tables or another website's. Visitors can only add or read what the plan
  says, with size limits; you can see the rows in Supabase > Table Editor.
- **Note:** a website's code (including its public Supabase key) is public on GitHub Pages.
  Don't use the Wizard for anything that needs a private login.

## Linking GitHub and Supabase

Each person links **their own** accounts in **Settings > Advanced > Connections**. Nothing is shared
between people, and the person running the app never sees anyone's access.

**Two ways to link:**

- **Connect with GitHub / Connect with Supabase:** the usual sign-in page. On GitHub you then
  pick **all or only some repositories** (Connections > *Choose repositories*). Needs the
  one-time app registration below.
- **Use an access token instead:** paste a GitHub fine-grained token or a Supabase access
  token. Works without any registration. The Connections screen shows which permissions to give.

Access is encrypted on the server (AES-GCM) and never sent back to the browser. Sign-in
access is renewed automatically when it expires. **Disconnect** deletes it.

**In a chat:** once something is linked, chips above the message box let you pick the chat's
repository (and working branch) and Supabase project. Then just ask, for example *"Find
why the sign-up page crashes and fix it"*. You'll see each step as a short line (tap it for
details):

- **Looking around runs on its own:** listing and reading files, searching code, issues and
  pull requests, GitHub Actions results and logs, tables, read-only queries, edge functions
  and logs.
- **Every change asks first** with an *Approve / Deny* card and an exact preview: file
  changes side by side (one column on a phone), or the SQL. This covers commits, new
  branches, pull requests, new repositories, database changes, function deploys and secrets.
  *Allow for the rest of this chat* skips the question in that chat (tap the chip to turn it
  off again).
- **The main branch is protected:** the AI works on a new branch and opens a pull request.
  To allow commits straight to the main branch, switch it on for that repository in the
  repository picker.
- **Stop** works at any point. A change that is waiting for you survives a page reload.
- The AI **can't run code** itself; to test, it pushes a branch and reads the GitHub
  Actions results.
- **Settings > Activity** lists everything the AI did in your accounts, including what you
  denied.

### Registering the sign-in apps (once)

Whoever runs a copy of Sage does this once. `<ref>` is your Supabase project ref and
`<app>` is where the web app is hosted (for example `https://you.github.io/sage/`).

**GitHub App** (for *Connect with GitHub*): <https://github.com/settings/apps/new>

1. **Name:** anything (for example *Sage for Alice*). **Homepage URL:** `<app>`.
2. **Callback URL:** `https://<ref>.supabase.co/functions/v1/connect/callback/github`.
   Keep **Expire user authorization tokens** ticked. Leave **Request user authorization
   (OAuth) during installation** unticked.
3. **Setup URL:** `<app>#/connections`, and tick **Redirect on update**, so people come back
   to the app after choosing repositories.
4. **Webhook:** untick **Active**.
5. **Repository permissions:** Contents, Pull requests and Workflows: *Read and write*;
   Issues, Actions and Metadata: *Read-only*. To let the AI create repositories, also
   Administration: *Read and write*.
6. **Where can this GitHub App be installed?** *Only on this account* for yourself, or
   *Any account* if other people use your copy.
7. Create it. Copy the **Client ID**, click **Generate a new client secret**, and note the
   app's short name from its page address (`github.com/apps/<slug>`).

Save them as `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` (secrets) and
`GITHUB_APP_SLUG` (variable).

**Supabase OAuth app** (for *Connect with Supabase*): in the Supabase dashboard, open your
**organization settings > OAuth Apps > Add application**.

1. **Website:** `<app>`. **Redirect URI:**
   `https://<ref>.supabase.co/functions/v1/connect/callback/supabase`.
2. **Permissions:** read access to organizations, projects and analytics (logs); read and
   write access to database, edge functions and secrets.
3. Save, then copy the **Client ID** and **Client secret** into `SB_OAUTH_CLIENT_ID` and
   `SB_OAUTH_CLIENT_SECRET` (secrets). (Supabase doesn't allow secret names that start with
   `SUPABASE_`, hence `SB_`.)

Also set `ALLOWED_ORIGINS` to your app's address: sign-in only returns people to sites on
that list (or to `localhost`).

**Good to know:**

- Database changes use Supabase's migrations endpoint when your plan has it, and otherwise
  run as a normal query (still only after you approve).
- A new repository the AI creates may need to be added under *Choose repositories* before
  the AI can open it (unless the app has access to all repositories).
- The AI needs a model that supports tool calls. DeepSeek's chat models do; if you switch
  `AI_BASE_URL` to another provider, pick a model with "function calling" / "tools".

## AI settings

These are Supabase secrets (Edge Functions > Secrets), or GitHub variables if you use the workflow.

| Name | Default | What it does |
|---|---|---|
| `DEEPSEEK_API_KEY` | none (required) | The AI key. `AI_API_KEY` works too. |
| `AI_BASE_URL` | `https://api.deepseek.com` | Any OpenAI-compatible API. |
| `AI_MODEL` | `deepseek-flash` | Model for **Fast**. |
| `AI_THINKING_MODEL` | same as `AI_MODEL` | Model for **Thinking**. |
| `AI_THINKING_PARAM` | `on` | Sends DeepSeek's `thinking` on/off switch. Set `off` for other providers. |
| `APP_NAME` | `Sage` | The name the AI uses for itself. |
| `MAX_INPUT_CHARS` | `200000` | Longest history sent. Older messages are dropped first. |
| `SIGNUP_CODE` | none | Invite code for accounts after the first. |
| `ALLOWED_ORIGINS` | any | Comma-separated sites allowed to call the functions (and to return to after GitHub / Supabase sign-in). |
| `TOKEN_ENCRYPTION_KEY` | derived from the service key | Encrypts linked GitHub / Supabase access. Changing it means everyone links again. |
| `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_SLUG` | none | Turn on *Connect with GitHub*. |
| `SB_OAUTH_CLIENT_ID`, `SB_OAUTH_CLIENT_SECRET` | none | Turn on *Connect with Supabase*. |
| `SITES_GITHUB_TOKEN` | none | Turns on the Website Wizard (see above). |
| `SITES_REPO` | `Projects` | The repo that holds your websites. |

DeepSeek changes model names from time to time. If replies fail with a model error, check
the model list in your DeepSeek dashboard and set `AI_MODEL` (and `AI_THINKING_MODEL`).
If DeepSeek ever rejects the thinking switch, the function retries once without it.

## Good to know

- **Security:** every table has row level security, so each person only sees their own
  chats. The AI key is only in Supabase secrets. The Supabase URL and anon / publishable
  key in `config.js` are designed to be public.
- **PINs:** a PIN is easier to guess than a long password. Supabase limits sign-in attempts,
  but use 6 to 8 digits if others know your username.
- **Long replies:** Supabase limits how long one function call may run, so a very long
  "Thinking" reply can be cut off. The part that arrived is kept, marked "Stopped".
- **Libraries** (in `web/vendor`, no CDN needed): marked, DOMPurify, highlight.js,
  supabase-js. Their licenses are in `web/vendor/LICENSES.txt`.
