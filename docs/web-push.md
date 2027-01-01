# Web Push

Notifies the PWA that a countdown Pomodoro finished, even while the app is suspended or
closed. Android keeps its local notifications; nothing changes there. Without
`EXPO_PUBLIC_VAPID_PUBLIC_KEY` the web app does not subscribe.

## How it works

1. The browser subscribes once permission is granted, and stores the subscription in
   `push_subscriptions` (one row per browser).
2. pg_cron runs `dispatch_due_pushes()` every 10 seconds. It calls the `send-push` Edge
   Function through pg_net only when a session is due.
3. The function claims the due rows (`claim_due_pushes()`, recorded in `push_deliveries`, so
   nothing is sent twice) and sends the push. Dead subscriptions (404/410) are deleted.
4. `public/sw.js` shows the notification.

The push carries a fixed title and text. Task names, descriptions and keys are never sent.

## Setup

Run these yourself; nothing here has been applied to the production project.

### 1. VAPID keys and cron secret

```sh
npx web-push generate-vapid-keys
openssl rand -base64 32          # the cron secret
```

Keep the private key and the cron secret out of the repo and out of Vercel.

### 2. Function secrets

```sh
supabase link --project-ref YOUR_PROJECT_REF
supabase secrets set \
  VAPID_PUBLIC_KEY=... \
  VAPID_PRIVATE_KEY=... \
  VAPID_SUBJECT=mailto:you@example.com \
  PUSH_CRON_SECRET=...
```

Use a real address in `VAPID_SUBJECT` (Apple rejects placeholders such as `localhost`).
`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided by Supabase.

### 3. Database

CLI 3.x targets the local stack unless told otherwise, hence `--remote`. The dry run must list
only migrations you expect to apply.

```sh
supabase db push --remote --dry-run
supabase db push --remote
```

The migration enables `pg_cron` and `pg_net` and schedules two jobs. Then add the two Vault
entries in the SQL editor (the cron secret must equal `PUSH_CRON_SECRET`):

```sql
select vault.create_secret(
  'https://YOUR_PROJECT_REF.supabase.co/functions/v1/send-push', 'push_function_url');
select vault.create_secret('YOUR_CRON_SECRET', 'push_cron_secret');
```

Check the schedule: `select jobname, schedule from cron.job;` should list `send-due-pushes`
at `10 seconds` (`* * * * *` on pg_cron older than 1.5).

### 4. Function

```sh
supabase functions deploy send-push
curl -i -X POST https://YOUR_PROJECT_REF.supabase.co/functions/v1/send-push   # expect 401
```

### 5. Vercel

Add `EXPO_PUBLIC_VAPID_PUBLIC_KEY` (the public key) to the project's environment variables
and redeploy; the value is built into the bundle.

## Manual test checklist

Use a short Pomodoro time (1 minute). After enabling notifications, check that the device has
a row: `select user_id, left(endpoint, 40), timezone from push_subscriptions;`

**Installed iOS PWA (iOS 16.4+)**

- [ ] In a Safari tab, Settings > Notifications says to add FlowTodo to the Home Screen.
- [ ] Add to Home Screen; the icon and name are right; the app opens without Safari's bars.
- [ ] Enable notifications from the button; a row appears.
- [ ] Start a session, lock the phone: the notification arrives at the end (about 10 s late at most).
- [ ] Start a session, swipe the app away: same.
- [ ] Tap the notification: the app opens on the Pomodoro screen.
- [ ] Pause, then lock: no notification.
- [ ] App in the foreground at the end: in-app alarm, at most one silent notification.
- [ ] Sound off in Settings: the notification is quiet (iOS may ignore this).
- [ ] Log out: the row is gone. Log in as another account: a new endpoint, and no pushes for the first one.

**Android Chrome** (tab and installed)

- [ ] Enable notifications, start a session, close the app: the notification arrives.
- [ ] Background the app without closing it: exactly one notification.
- [ ] Tap it with the app open: it switches to Pomodoro without reloading or locking.
- [ ] Turn "Pomodoro finished" off, repeat: nothing arrives.

**Desktop** (Chrome or Edge, Firefox, Safari)

- [ ] Close the tab during a session (browser still running): the notification arrives.
- [ ] Keep the tab in the background: one notification, not two.
- [ ] Count-up mode: nothing is pushed.

## Known limits

- **Offline changes.** The web app is local-first, so the server only knows synced sessions.
  A session started, paused or ended offline may give no push, or an outdated one.
- **An open page wins.** A running app pauses the session when its time is up and syncs that
  at once, so other devices usually get no push. The push covers a suspended or closed app.
- **Timing.** The server compares with the start time written by the device, so a wrong
  device clock shifts the push.
- **At most once.** A delivery is recorded before it is sent. If sending fails (after one
  retry on 429/5xx), it is not attempted again.
- **Always visible.** Safari revokes subscriptions that receive silent pushes, so a focused
  app still gets a (quiet) notification.
- **Removed access.** A session revoked elsewhere cannot delete its row; the browser
  unsubscribes and the server removes the row on the next 404/410.
- **Rotating VAPID keys.** Devices subscribe again when next opened. Run
  `delete from push_subscriptions;` after a rotation to drop the old rows.
- Localhost registers no service worker, so push can only be tried on a deployed build.

## Development

```sh
# Edge Function
cd supabase/functions/send-push && deno check --no-lock index.ts handler_test.ts && deno test --no-lock handler_test.ts
# SQL (needs the local Supabase stack)
supabase test db
```
