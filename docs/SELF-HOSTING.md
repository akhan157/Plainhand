# Deploy your own Plainhand website (optional)

Most people don't need this. **The local app is Plainhand.** The one-line installer in
the [README](../README.md#quick-start) gives you every feature, costs nothing, and keeps
your files on your computer. If you only want to check your applications from your
phone, use **Workspace → Remote view (Vercel)** in the local app. It publishes a
password-protected, read-only copy to your own Vercel account
([details](PLAINHAND-BROWSER-APP.md#remote-view-optional-vercel)).

There is no shared Plainhand website. If you want Plainhand as a website you can sign
in to from any browser or install on your phone, you run your own copy on your own
accounts. This guide is for people who are comfortable with a terminal, environment
variables and a database console. It takes about an hour.

## What you get, and what you don't

| | Local app | Your own website |
| --- | --- | --- |
| Cost | $0 | $0 on the free plans below |
| Where your data lives | Your computer | Your Supabase database |
| AI | Connects to your Claude, ChatGPT or Gemini account directly | You add Plainhand to your own Claude or ChatGPT chat as a custom connector; the website doesn't run AI itself |
| Filling application forms | Yes, in its own application browser | No. You use the apply kit (copy buttons and your PDFs), or the Chrome/Edge extension (developer preview) pointed at your site |
| Phone | Read-only remote view | Full website, installable as an app (PWA) on iPhone and Android |
| Backups | Your computer's backups, plus **Workspace → Export** | None on Supabase Free. Use **Workspace → Export** regularly |

## What you need

- A free [Vercel](https://vercel.com) account (Hobby plan, which is for personal,
  non-commercial use).
- A free [Supabase](https://supabase.com) project. Free projects pause after a week
  with no activity; you can restore them from the Supabase dashboard.
- A Google Cloud OAuth client, only if you want "Sign in with Google". Email sign-in
  links work without it.
- Node.js 22.17 or newer and `git` on your computer, plus `psql` (or you can use the
  Supabase SQL editor instead).

## 1. Get the code

```bash
git clone https://github.com/akhan157/Plainhand.git plainhand-site
cd plainhand-site
npm ci
```

Use a fork if you want to keep your own changes.

## 2. Create the Supabase project

1. In Supabase, create a new project. Pick a strong database password and save it in
   your password manager.
2. Apply the schema. Either paste `plainhand/cloud/schema.sql` into **SQL Editor** and
   run it, or:

   ```bash
   psql "<your Supabase session connection string>" -v ON_ERROR_STOP=1 -f plainhand/cloud/schema.sql
   ```

   It is safe to run again. Do this after every Plainhand update too, because new
   releases can add tables.
3. Write down these values from **Project Settings**:
   - **API → Project URL**: this is `SUPABASE_URL`.
   - **API Keys → publishable key** (`sb_publishable_…`): this is
     `SUPABASE_PUBLISHABLE_KEY`.
   - **API Keys → secret key** (`sb_secret_…`): this is `SUPABASE_SECRET_KEY`. Keep it
     secret. Plainhand uses it only to delete a person's sign-in when they delete their
     account.
   - **Database → Connection string → Transaction pooler** (port 6543): this is
     `DATABASE_URL`, with your database password filled in.

## 3. Deploy to Vercel

From the `plainhand-site` folder:

```bash
npx --yes vercel@65.12.1 login
npx --yes vercel@65.12.1 link          # create a new project, e.g. "my-plainhand"
```

In the Vercel dashboard, open the project → **Settings**:

- **General → Node.js Version:** 22.x or 24.x.
- **Environment Variables** (Production). The names are also in
  [`.env.hosted.example`](../.env.hosted.example):

| Name | Value |
| --- | --- |
| `SITE_URL` | Your site's address, e.g. `https://my-plainhand.vercel.app`. HTTPS, no trailing slash |
| `DATABASE_URL` | The transaction pooler connection string from step 2 |
| `SUPABASE_URL` | From step 2 |
| `SUPABASE_PUBLISHABLE_KEY` | From step 2 |
| `SUPABASE_SECRET_KEY` | From step 2 |
| `SESSION_SECRET` | A random value of at least 32 characters: `openssl rand -base64 48` |
| `CRON_SECRET` | Another, different random value of at least 32 characters |
| `PLAINHAND_EXTENSION_IDS` | Leave empty for now (see step 6) |

Then build and deploy:

```bash
npx --yes vercel@65.12.1 pull --environment=production
npx --yes vercel@65.12.1 build --prod
npm run check:cloud:build
npx --yes vercel@65.12.1 deploy --prebuilt --prod
rm -rf .vercel/.env*    # vercel pull wrote your secrets here; don't keep them
```

`SITE_URL` must match the address people actually open. If you use a custom domain,
set it to that domain and redeploy.

Check it:

```bash
SITE_URL=https://my-plainhand.vercel.app node scripts/cloud/http-smoke.mjs
```

The daily clean-up job in `vercel.json` (`/api/cron/daily`, once a day) is allowed on
the Hobby plan.

## 4. Turn on sign-in

In Supabase → **Authentication → URL Configuration**:

- **Site URL:** your `SITE_URL`.
- **Redirect URLs:** add `https://my-plainhand.vercel.app/auth/callback`.

**Email sign-in** works with Supabase's built-in email sender, which allows only a few
emails an hour. For more, add your own SMTP provider under
**Authentication → Emails → SMTP Settings**.

**Google sign-in (optional):**

1. In Google Cloud Console, create an OAuth client of type **Web application**. Add
   Supabase's callback, `https://<your-project-ref>.supabase.co/auth/v1/callback`, as an
   authorized redirect URI.
2. In Supabase → **Authentication → Sign In / Providers → Google**, turn it on and paste
   the client ID and secret.

The Google button appears on your sign-in page once Supabase reports the provider as
on.

## 5. Connect your AI

Sign in to your site and open **Connect your AI**. It shows your own connector address
(`https://my-plainhand.vercel.app/mcp`) and the steps to add it as a custom connector in
Claude or ChatGPT. You need a plan that allows custom connectors. The website never
runs AI itself; your chat does the work through the connector.

## 6. The Chrome/Edge extension (optional, developer preview)

The extension isn't in the Chrome Web Store, so you load it unpacked:

1. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and
   pick the `extension/` folder.
2. Copy the extension's ID from that page.
3. Add it to `PLAINHAND_EXTENSION_IDS` in Vercel (comma-separated if you have several)
   and redeploy. Your site refuses extension sign-ins from any ID that isn't listed.
4. Click the extension, type your site's address (e.g. `my-plainhand.vercel.app`) and
   press **Sign in to Plainhand**.

The ID of an unpacked extension depends on the folder you load it from. If you move
the folder, update the ID.

## 7. Backups

Supabase's Free plan has no database backups. Export your workspace yourself:
**Workspace → Export workspace** saves a file you can import into this site or into the
local app. Do it regularly.

For automatic nightly encrypted backups to storage you control, follow
[HOSTED-BACKUPS.md](HOSTED-BACKUPS.md). It runs as a GitHub Actions workflow in your
fork. The workflow has no schedule in this repository; you add one in your fork once
backups are set up. Some storage providers ask for a payment method even on their free
tier.

## 8. Moving between the local app and your website

In one, choose **Workspace → Export workspace**. In the other, choose
**Workspace → Import**. Your profile, resume, jobs, writing samples, answer bank and
corrections move across. Connections, browser sign-ins and approvals reset on purpose,
so you review and reconnect them.

## Updating

```bash
git pull
npm ci
psql "<your connection string>" -v ON_ERROR_STOP=1 -f plainhand/cloud/schema.sql
npx --yes vercel@65.12.1 build --prod && npx --yes vercel@65.12.1 deploy --prebuilt --prod
```

## Taking it down

Delete the Vercel project (**Settings → Delete Project**). Then pause or delete the
Supabase project. Deleting the Supabase project deletes everyone's data on it, so
export first.

## The Android app

The Android app in `mobile/` is build-from-source only, and it is set up for one
website address. To use it with your site, change `server.url` in
`mobile/capacitor.config.json`, `HOST` in
`mobile/android/app/src/main/java/org/plainhand/app/HostedSignIn.java`, and the
`/auth/callback` host in `mobile/android/app/src/main/AndroidManifest.xml`, then build
it as described in [MOBILE.md](MOBILE.md).
