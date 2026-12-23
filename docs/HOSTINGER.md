# Go live on Hostinger web hosting (Business plan) + Supabase

## How it fits together

- **App:** a Hostinger *Web App*, deployed from the GitHub `main` branch. Every push deploys again.
- **Database:** Supabase PostgreSQL, through the **Session pooler** address (port 5432).
- **Build:** `npm run build` notices the PostgreSQL address. It then checks the settings, applies migrations, closes Supabase's web API for the tables, prepares nine known sites (a site is shown once it has a supervisor account; other sites are added by typing their name) and creates the accounts in `SETUP_ACCOUNTS`.
- **Background work:** the worker runs inside the app (`PUSH_WORKER_INLINE=true`). Hostinger stops an idle app, so a cron job calls `/api/cron` every minute.
- **Chat files:** stored in `<domain folder>/chat-files`, outside the folders that a deploy replaces.

## Steps

1. **Supabase:** create a project. Under *Connect*, copy the *Session pooler* address and put the database password in it. If the password has characters such as `@ # / %`, choose one with only letters and digits.
2. **Settings:** run `npm run hosting:env -- --url https://your-domain.com`, open `.secrets/hostinger.env` and replace the `DATABASE_URL` value.
3. **Hostinger:** *Websites → Create site → Web App*, pick the domain, import the GitHub repository. Framework Next.js, Node 22.x, branch `main`, build command `npm run build`. Import `.secrets/hostinger.env` as environment variables. Deploy.
4. **Cron:** *Advanced → Cron Jobs*, paste the line from `.secrets/hostinger-cron.txt`, every minute (`* * * * *`).
5. **Accounts:** the Admin signs in with `SETUP_ADMIN_PASSWORD` and chooses a new password within 72 hours. Under *Supervisor accounts → Management accounts*, *Reset password* gives each other person a temporary password.
6. **Afterwards:** remove `SETUP_ADMIN_PASSWORD` from Hostinger and keep a private copy of `hostinger.env`. The VAPID keys must never change, or every phone has to enable notifications again.

## If something goes wrong

- **Build stops at "check hosting settings":** the log names the variable to fix.
- **Admin's first password expired:** deploy again; it is renewed while the Admin has not signed in yet.
- **Add a management account later:** add it to `SETUP_ACCOUNTS` and deploy again. Existing accounts are not touched.

## Backups

Supabase's free plan has no automatic backups. Use a paid plan or take regular `pg_dump` copies, and copy the `chat-files` folder as well.
