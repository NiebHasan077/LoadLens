# LoadLens quickstart

This guide gets a local copy running with either the deterministic scheduler or
the optional AI features, which use the Claude API by default.

## 1. Prerequisites

- Git
- Node.js 22.19 or newer
- pnpm 11 (the repository records `pnpm@11.16.0`)
- Optional: a Claude API key from the Claude Console, or an OpenRouter key

Confirm the required tools:

```bash
node --version
pnpm --version
git --version
```

## 2. Clone and install

```bash
git clone https://github.com/NiebHasan077/LoadLens.git
cd LoadLens
pnpm install
```

## 3. Configure the environment

Create the ignored local environment file:

```bash
cp .env.example .env.local
```

### Run without AI

Leave the placeholder keys in `.env.local` unchanged. The
Weekly Planner's local scheduler, manual calendar editing, course planning,
heatmaps, conflict checks, metrics, and persistence remain available. Coach and
AI generation will report that the provider is unavailable without changing
calendar state.

### Enable AI features

Edit `.env.local` and replace only the placeholder value of the Claude key:

```dotenv
AI_PROVIDER=claude
ANTHROPIC_API_KEY=your_real_claude_api_key
```

That is all Claude needs. The default model is `claude-opus-5-5`, and
`.env.example` lists the optional model and effort settings.

To use OpenRouter instead, set its key and say so. A key alone never selects
a provider:

```dotenv
AI_PROVIDER=openrouter
OPENROUTER_API_KEY=your_real_openrouter_key
```

To keep Claude as the provider and let OpenRouter cover for it when Claude is
rate limited, overloaded or times out, set both keys and add:

```dotenv
AI_FALLBACK_PROVIDER=openrouter
```

The fallback is off by default, because with it a student's text can reach a
second provider. Another provider or fallback also makes another AI Notice, so
LoadLens asks every student again.

Keep the key server-side. Do not add it to source code, use a `VITE_` or
`NEXT_PUBLIC_` prefix, paste it into an issue, or commit `.env.local`.

The generator and Coach settings stay independent even when they use the same
model. This lets deployments tune latency and cost without changing validation.

### Connect Canvas calendars

Calendar files (`.ics`) work without any setting. So that students can connect
their Canvas calendar too, give the server a key of its own, which encrypts the
private link to each calendar. This prints one:

```bash
openssl rand -base64 32
```

Put it into `.env.local`:

```dotenv
CANVAS_LINK_KEY=the_line_that_openssl_printed
```

Keep this key as secret as the others. With another key the kept links no longer
open, and students connect their calendar again.

### Let students sign in with Google

Without this, a plan belongs to the one browser that made it. To let students keep
their plans in an account, create a client for LoadLens at Google, which is free:

1. Open the [Clients page of the Google Auth Platform](https://console.developers.google.com/auth/clients)
   and choose a project or create one. For a new project Google first asks for the
   app's name, an email address for support, the audience, which is **External**, and
   an address where Google can reach you.
2. Choose **Create client**, and the type **Web application**.
3. Under **Authorized redirect URIs** add `http://localhost:3000/api/account/callback`,
   with the port that the development server prints. A deployed LoadLens needs one
   more, `https://<its address>/api/account/callback`.
4. Copy the client ID and the client secret into `.env.local`. Google shows the
   whole secret only now.

```dotenv
GOOGLE_CLIENT_ID=your_client_id
GOOGLE_CLIENT_SECRET=your_client_secret
```

Restart `pnpm dev`, and both planners end with **Sign in with Google**.

The project can stay in the status **Testing**. LoadLens asks for nothing but the
student's address, and for that alone Google applies neither its list of test users
nor its warning about unverified apps nor its limit of seven days
([Google's rules](https://support.google.com/cloud/answer/15549945)). Google's page
names LoadLens by its web address. For its name and logo there, Google first
[verifies the brand](https://support.google.com/cloud/answer/15549049), which takes a
home page and a privacy policy on a domain of your own. Google deletes a client that
nobody has used for six months, after an email to you.

## 4. Start LoadLens

```bash
pnpm db:migrate:local
pnpm dev
```

Open the URL printed in the terminal. It is normally
<http://localhost:3000/>; Vite will select another port if that one is busy.

The local Cloudflare development runtime supplies a D1-compatible `DB` binding,
kept in `.wrangler/state`. LoadLens never creates its own tables: they come
from the migrations in `drizzle/`, and `pnpm db:migrate:local` applies them to
the local database. Run it before the first `pnpm dev` and again whenever a
new migration arrives.

## 5. Verify the main workflows

### Weekly Planner

1. Open **Weekly planner**.
2. Confirm the current week appears with no work in it, then choose **Load demo
   week** and confirm the sample calendar and feasibility metrics appear.
3. Click an open half-hour cell or **Add task** and create a personal item.
4. Confirm the plan is labelled **Local scheduler**. It needs no API key.
5. If a key is configured, choose **Plan with AI**, read what LoadLens sends to
   the AI model, choose **Turn on AI**, then **Try another AI plan**.
6. Open **Ask LoadLens**, ask `What is my busiest day?`, and try one task move.
7. Confirm the move remains a preview until **Apply**, then test Undo.
8. Choose **Reset weekly data**, then **Read a syllabus**, and give it a PDF.
   Confirm that nothing enters the planner before **Add to my planner**, and that
   what does waits under **Estimate needed**.

### Course Planner

1. Open **Course planner**.
2. Select and deselect candidate sections.
3. Add a common task or click an open calendar cell.
4. Switch between **Schedule** and **Workload heatmap**.
5. Confirm course conflicts are explained but official meeting times cannot be
   edited through Coach.

Planner snapshots should survive a refresh in the same browser. Coach messages
are intentionally session-only and disappear after refresh or **New conversation**.

## 6. Run the checks

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:rendered
pnpm eval:coach -- --mode=fixture
```

`pnpm test:rendered` tests the built worker, so run `pnpm build` first.

With the development server and a funded provider key available:

```bash
pnpm eval:coach -- --mode=live --base-url=http://localhost:3000
```

The evaluation agrees to the AI Notice of a server that uses Claude alone. For
another setup, name its providers, for example
`LOADLENS_EVAL_RECEIVERS=claude,openrouter` for one with a fallback.

Live evaluation sends billable model requests. Fixture evaluation does not.

`scripts/live-check.ts` checks every AI feature against the Claude API. It needs a
build but no running server, and it stops before the total could pass the budget
that you give it:

```bash
pnpm build
node --env-file=.env.local --experimental-strip-types \
  scripts/live-check.ts --budget-usd=4 --out=live-check-report.json
```

With `--dry-run` it answers in place of Claude, so it costs nothing and needs no key.
With `--checks=coach --coach=when-study-time`, for example, it sends only that.

## 7. Production configuration

LoadLens runs as a Cloudflare Worker with a D1 database, and Workers Free is enough to
start with. `wrangler.jsonc` holds its Cloudflare settings: the D1 binding `DB`, whose
tables come from the migrations in `drizzle/`, the compatibility flags, the logs, the
daily cleanup and the public address. It needs no account id or key, because Wrangler
takes the account from `wrangler login`, and the keys are Worker secrets.

Once, in your own account:

1. Sign in with `pnpm exec wrangler login`. The app's address will hold your account's
   public name, which Cloudflare makes from your email address. Under **Workers & Pages**
   in the dashboard you can change it, best before the first deployment.
2. Create the database with `pnpm exec wrangler d1 create loadlens`, and put the
   `database_id` that it prints into `wrangler.jsonc`.
3. Deploy the first version:

   ```bash
   pnpm build
   pnpm exec wrangler d1 migrations apply DB --remote
   pnpm exec wrangler deploy
   ```

   The last command prints the address of the site.
4. Store the secrets that the features need, each with
   `pnpm exec wrangler secret put <name>`, or in the Cloudflare dashboard under the
   Worker's **Settings**, as type **Secret**:

| Secret | What it is for |
| --- | --- |
| `ANTHROPIC_API_KEY` | The AI features. `OPENROUTER_API_KEY` too if OpenRouter is the provider or the fallback |
| `CANVAS_LINK_KEY` | Connecting a Canvas calendar. `openssl rand -base64 32` makes one |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Signing in. The client at Google needs the deployment's own address with `/api/account/callback` behind it as a redirect URI |

The other settings in `.env.example` are no secrets. All of them have a default. In the
dashboard they are of type **Text**, and a new version leaves them as they are. To turn
the AI off for a while, set `AI_DAILY_REQUESTS_TOTAL` to 0.

Every version after the first goes online with one command, which takes about three
minutes:

```bash
SITE_URL=https://loadlens.<public name>.workers.dev pnpm release
```

It applies the migrations, puts the new files online before the page that asks for them,
and looks whether the site answers as it should. If not, or when you stop it with Ctrl+C,
it brings the version from before back and fails. [docs/architecture.md](docs/architecture.md#how-a-version-gets-online)
says why it goes in this order. `SITE_URL` is the address of the site. It also gets into
the page, so that a link to LoadLens shows its picture elsewhere.

### Let GitHub put every version online

The job `release` in `.github/workflows/ci.yml` does the same for each push to `main` that
has passed all checks. Once, it needs:

1. An API token of your Cloudflare account, which the dashboard makes under **Manage
   Account**, **Account API tokens**, with the permissions **Workers Scripts** (edit),
   **D1** (edit) and **Account Settings** (read). Newer lists call the first one
   **Workers** (editor).
2. An environment named `production` in the GitHub repository, under **Settings**,
   **Environments**. Allow it for the branch `main` alone, so that no other branch gets
   the token.
3. Three secrets in that environment: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`,
   which the dashboard shows under **Workers & Pages**, and `SITE_URL`, the address of
   the site.

Without the token the job says that the version stays offline, and passes.

Do not place a key in GitHub repository files. If a deployment service builds
from GitHub, configure the key in that service's secret manager. GitHub Pages is
not sufficient because it cannot run the server routes or D1 binding.

## Troubleshooting

### The requested port is already in use

Use the alternate URL printed by Vite, or start on a chosen port:

```bash
pnpm dev --port 3001
```

### AI generation or Coach says unavailable

- Read the server's log. With the first request after a start it names each AI
  setting that LoadLens cannot use and what follows from it, such as
  `ANTHROPIC_API_KEY is not set, so the AI features are off`.
- Confirm `.env.local` exists in the repository root.
- Confirm `AI_PROVIDER` names the provider whose key you set. An OpenRouter
  key with no `AI_PROVIDER=openrouter` leaves the AI features off.
- Confirm the key is active and the account has credit.
- Restart `pnpm dev` after changing environment values, and reload the page. A
  page that is older than a change of provider gets the answer that LoadLens
  first has to show what it sends.
- Confirm the configured model supports structured JSON output.
- `The AI fallback did not answer either` in the log comes with the status that
  the fallback's provider gave. A 401 there means a key that it does not accept.
- Keep planning with the local scheduler while the provider is unavailable.
  Every edit replans locally, and **Plan with AI** tries the provider again.

### Signing in with Google fails

- **Google says `redirect_uri_mismatch`:** the client does not list the address that
  LoadLens is open at, with `/api/account/callback` behind it. `localhost` and
  `127.0.0.1` count as two addresses, and so does every port. A change there can take
  Google from five minutes to a few hours.
- **LoadLens says it could not sign you in:** the server log has the reason.
  `google_refused 401 invalid_client` means a wrong secret, and
  `not_begun_in_this_browser` that the student took more than ten minutes at Google,
  or that the browser keeps no cookies.
- **There is no button:** one of the two settings is missing, or still has its
  placeholder.

### A release fails

`pnpm release` ends with a line that has the reason. On GitHub it is in the last step of
the job `release`:

- **Cloudflare refuses a request, as with `Authentication error [code: 10000]`:** the token
  has expired, or lacks one of its permissions. A token that may only read gets as far as
  `wrangler deploy failed`. Give it the permission in Cloudflare's dashboard. The token stays
  the same, so GitHub keeps it, and **Re-run failed jobs** starts the release again. Nothing
  has changed online.
- **`Headers.set: "…`:** the token was stored with a line break in it. Store it again.
  Nothing has changed online.
- **An address answered 500, or it was not everywhere after five minutes:** the version
  from before is online. The logs of the Worker in Cloudflare's dashboard have the error.
  When the line above says that the version from before does not answer as it should
  either, the cause lies outside of the new version, as in the database.
- **The version from before did not come back:** the new one may still be online. Run the
  command that the line names.

### An AI schedule is rejected

This is expected safety behavior when a candidate overlaps, misses required
work, violates a deadline, exceeds capacity, or becomes too uneven. Retry once
or use the validated local scheduler; rejected output never modifies the saved
calendar.

### Saved data or AI requests fail with a database error

The server log names the missing table and says how to apply the migrations:
`pnpm db:migrate:local` for the dev server, or
`wrangler d1 migrations apply DB --remote` for a deployed database.

A local database that an older LoadLens set up already has some of the
tables, so a migration stops with `table <name> already exists`. Record the
migration that creates that table as applied, run `pnpm db:migrate:local`
again, and repeat until it finishes:

| Table | Migration |
| --- | --- |
| `planner_states` | `0000_magenta_dark_phoenix.sql` |
| `ai_usage` | `0001_icy_vivisector.sql` |
| `ai_rate` | `0002_elite_stingray.sql` |
| `ai_budget` | `0003_dazzling_talon.sql` |

```bash
pnpm exec wrangler d1 execute DB --local --command "INSERT INTO d1_migrations (name) VALUES ('0000_magenta_dark_phoenix.sql')"
```

The later migrations then run as usual. Never record them as applied by
hand: `0005_planner_owner_columns.sql` moves the saved weeks and course drafts
to the current table and keeps them, and without it `0006` would leave them
unreadable.

The local database holds only what your own runs saved. To start it fresh
instead, delete `.wrangler/state/v3/d1` and run `pnpm db:migrate:local`.

### Saved sample changes are inconvenient

Use **Reset weekly data** or **Reset course draft** in the interface. Each reset
affects only the selected planner, in this browser or in the account that is
open, and asks before it deletes work of yours. The Weekly Planner then opens on the current week; choose **Load demo week**
for a fresh sample.

## Security check before pushing a fork

```bash
git check-ignore .env.local
git ls-files .env.local
git status --short
```

The first command should print `.env.local`, the second should print nothing,
and the status output should not include an environment file.

CI also scans every commit for keys with gitleaks, using the rules in
`.gitleaks.toml`. With gitleaks installed, the same scan runs locally:

```bash
gitleaks git --redact --config .gitleaks.toml .
```
