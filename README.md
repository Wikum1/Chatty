# Chatty — Next.js + MySQL Real-Time Chat App

Chatty is a WhatsApp-style real-time chat web app with black/green branding, light mode, dark mode, MySQL database, JWT authentication, and Socket.IO messaging.

## Stack

- Frontend: Next.js, TypeScript, Tailwind CSS
- Backend: Node.js, Express, TypeScript
- Real-time: Socket.IO
- Database: MySQL
- ORM: Prisma
- Auth: JWT + bcrypt

## Main Features Included

- Register and login
- JWT authentication
- WhatsApp-style chat dashboard
- Black + green UI
- Light mode and dark mode
- Search users
- Start one-to-one chat
- Real-time message sending
- Message history from MySQL
- Online/offline status
- Last seen support
- Typing indicator
- Unread count in schema
- Seen receipt support in schema/API/socket
- Edit message API/socket
- Delete for everyone API/socket
- Group chat API structure
- Pin chat API
- Archive chat API
- Block/unblock user API
- Reactions database/API structure

## Folder Structure

```txt
chatty/
├── backend/
│   ├── prisma/
│   │   └── schema.prisma
│   ├── src/
│   │   ├── controllers/
│   │   │   ├── auth.controller.ts
│   │   │   ├── chat.controller.ts
│   │   │   ├── message.controller.ts
│   │   │   └── user.controller.ts
│   │   ├── middleware/
│   │   │   ├── auth.ts
│   │   │   └── errorHandler.ts
│   │   ├── routes/
│   │   │   ├── auth.routes.ts
│   │   │   ├── chat.routes.ts
│   │   │   ├── message.routes.ts
│   │   │   └── user.routes.ts
│   │   ├── services/
│   │   │   ├── chat.service.ts
│   │   │   └── message.service.ts
│   │   ├── socket/
│   │   │   └── index.ts
│   │   ├── types/
│   │   │   └── express.d.ts
│   │   ├── utils/
│   │   │   └── jwt.ts
│   │   ├── app.ts
│   │   ├── config.ts
│   │   ├── prisma.ts
│   │   └── server.ts
│   ├── .env.example
│   ├── package.json
│   └── tsconfig.json
│
├── frontend/
│   ├── src/
│   │   ├── app/
│   │   │   ├── (auth)/login/page.tsx
│   │   │   ├── (auth)/register/page.tsx
│   │   │   ├── (main)/chat/page.tsx
│   │   │   ├── globals.css
│   │   │   ├── layout.tsx
│   │   │   └── page.tsx
│   │   ├── components/
│   │   │   ├── chat/
│   │   │   │   ├── ChatLayout.tsx
│   │   │   │   ├── ChatSidebar.tsx
│   │   │   │   ├── ChatWindow.tsx
│   │   │   │   └── MessageBubble.tsx
│   │   │   └── common/Avatar.tsx
│   │   ├── contexts/
│   │   │   ├── AuthContext.tsx
│   │   │   ├── SocketContext.tsx
│   │   │   └── ThemeContext.tsx
│   │   └── lib/
│   │       ├── api.ts
│   │       ├── chat.ts
│   │       └── types.ts
│   ├── .env.example
│   ├── package.json
│   ├── postcss.config.mjs
│   ├── next.config.ts
│   └── tsconfig.json
│
└── database/
    └── init.sql
```

## Step 1 — Create MySQL Database

For a new installation, open the MySQL terminal or phpMyAdmin SQL tab as a
database administrator and run `database/init.sql` to create `chatty_db`.
Create a dedicated account for Chatty. Choose a username and a unique,
randomly generated password, then replace both placeholders in the following
SQL before executing it.

```sql
CREATE USER IF NOT EXISTS 'YOUR_DB_USER'@'localhost' IDENTIFIED BY 'YOUR_DB_PASSWORD';
GRANT ALL PRIVILEGES ON chatty_db.* TO 'YOUR_DB_USER'@'localhost';
```

Use the same username and password in the database connection URL. Percent-encode
the username and password components if they contain URL-reserved characters.
With XAMPP, use the administrative account to provision the dedicated Chatty
account.

Existing installations can continue using their current database, account and
private environment file. Account creation and password changes are separate
administrative operations.

## Step 2 — Setup Backend

For a new installation, copy the environment template.

```bash
cd backend
cp .env.example .env
```

For a new installation, replace the database username and URL-encoded password
placeholders in the private `backend/.env`:

```env
DATABASE_URL=mysql://YOUR_DB_USER:YOUR_URL_ENCODED_DB_PASSWORD@localhost:3306/chatty_db
```

Set a unique JWT signing secret in that file before starting the backend.
Continue with the existing setup commands.

```bash
npm install
npx prisma generate
npx prisma migrate dev --name init
npm run dev
```

Backend runs on:

```txt
http://localhost:5000
```

Health check:

```txt
http://localhost:5000/health
```

## Step 3 — Setup Frontend

Open a second terminal:

```bash
cd frontend
cp .env.example .env.local
npm install
npm run dev
```

Frontend runs on:

```txt
http://localhost:3000
```

## Step 4 — Test Chat

1. Register user 1 in one browser.
2. Register user 2 in another browser or incognito window.
3. Search user 2 from user 1 account.
4. Start chat.
5. Send messages.
6. Check real-time messages and online status.

## Public repository preparation

- Before publishing, verify whether any installation still uses the fixed
  database password from earlier development instructions. Rotate that password
  on each affected installation and update its private connection URL. Once the
  historical development password is unused or rotated everywhere, its presence
  in Git history alone requires no credential-related history cleanup.
- In GitHub **Settings → Emails**, enable **Keep my email addresses private** and
  copy the GitHub-provided noreply address. From this repository's root, replace
  the placeholder and run:

  ```bash
  git config --local user.email "YOUR_GITHUB_NOREPLY_EMAIL"
  ```

  This configures future commits in this repository. Existing commits retain
  their author and committer email addresses. Review their public visibility
  before publishing.
- Review the tracked screenshots in `artifacts/milestone-4/` for private user
  data. Git ignore rules protect new local artifacts, while already tracked
  screenshots remain part of the repository and its history.

## Private chat attachments

Uploads return an attachment ID. The message send operation links the ID to a
single message. The browser requests files from the same-origin
`/api/media/messages/:messageId` route, which streams bytes from Express after
it checks the viewer's current membership. Document responses download as files,
and audio and video support byte-range requests.

Set the backend's `CLIENT_URL` to the frontend origin. Use an HTTPS origin in
deployed environments. Loopback HTTP is supported for local development. With
the local Next.js proxy, set
`CHATTY_API_URL` on the Next.js server if it uses a different upstream from
`NEXT_PUBLIC_API_URL`. Both API base URLs include `/api`. Set the REST proxy
upstream when building Next.js. Browser HTTP requests use the frontend's
same-origin `/api`, an HttpOnly session cookie, and a session-bound CSRF header
for authenticated writes. Sign in again to obtain the cookie if your session
predates this change. Socket.IO connects through the same-origin
`/socket.io` proxy and verifies the session cookie and CSRF token on each
connection. For the Next.js development proxy, set `NEXT_PUBLIC_SOCKET_URL` at build time if Socket.IO uses a
different upstream from the API. HTTP and Socket.IO require the browser session
cookie. Older sign-ins require reauthentication. The media session
lasts at most five minutes, renews while the user is signed in, and is revoked
on logout. The current session store is local to the Express process. Deploy
one Express instance for media, or provide a shared session store before
distributing requests across instances.

The upload limit is 50 MiB. The API checks file signatures or container
structure, plus the upload category. Unverified historical files are retained
and cannot be served through a message without reliable ownership evidence.
`CHATTY_UPLOAD_DIR` defaults to `uploads` under the backend working directory in
development. Production requires an explicit absolute, existing local
directory outside the Chatty project and public web roots. Use a persistent
volume with hard-link support, such as NTFS on Windows or ext4 on Linux.
Provision the directory for the backend service account with private access
(owner-only permissions such as `0700` on POSIX). On Windows, restrict the
directory ACL to the service account and designated administrators, including
inherited permissions; Node's POSIX mode flags do not establish Windows ACLs.
Verify the expected storage volume is mounted before starting the backend.
When relocating existing storage, stop the backend, back up and copy the entire
directory structure, then update the private environment. Relative attachment
paths in MySQL stay the same.

The authenticated upload route admits at most `CHATTY_UPLOAD_CONCURRENCY`
simultaneous requests per backend process (default 2, range 1–8) before parsing
the large JSON body. It reserves up to 50 MiB for each admitted request and
requires `CHATTY_UPLOAD_MIN_FREE_BYTES` additional free space on the storage
volume (default 268435456, or 256 MiB). Capacity is checked again before writing.
Busy uploads return 429, insufficient space returns 507, and unavailable
storage returns 503. The free-space check is conservative and local to one
process; other filesystem writers can change available space.

The backend reserves the unique attachment path in a database transaction,
writes an exclusively created temporary file with private mode, syncs and
closes it, then publishes it through a same-directory hard link. That link
cannot overwrite an existing file. Only after publication does the metadata
transaction commit. A failed write rolls back the registration; a published
file with an uncertain commit is retained for safe recovery. Filesystem
durability across power loss depends on the target filesystem and storage.

To review cleanup candidates after building the backend, run:

```bash
npm run attachments:cleanup -- --dry-run
```

The default is a dry run. An operator can pass `--apply` after approving the
reported scope. The command covers expired unclaimed uploads and attachments
of deleted messages. It also reports and recovers recognized temporary files
and unregistered validated files after a 24-hour grace period. It checks
the file age, canonical path and database references, waits for concurrent
attachment registrations using a row lock, and preserves referenced media
and ambiguous files. A stale temporary hard link for an attached file is
removed only when its final file is the same inode. Unrecognized files and
unregistered files in the old legacy directory layout require manual review.
Run cleanup using the same storage root and schema as the backend. Upgrade
all writers before applying recovery, including the older UUID-only
temporary-file format. Cleanup is repeatable after interruption.

Run the focused storage suite with `npm run test:media-storage` and the
attachment regression suite with `npm run test:attachments` from
`backend` after building. Set `CHATTY_TEST_DATABASE_URL` to an initialized,
dedicated MySQL schema named `chatty_attachment_test_*` on a disposable instance. The suites use
synthetic data and its own temporary upload directory. Install the frontend
dependencies first so the suite can verify messages through Socket.IO.

## Application security

### Operator database and media recovery

Use the native MySQL 8 client and dump utilities. Provision private, persistent
backup storage outside the project and media directories, and restrict its ACL
to the recovery operators. Keep a randomly generated 32-byte base64url
`CHATTY_BACKUP_KEY` in a separate protected secrets backup. Losing it makes
the backup unreadable. Keep the application JWT, MFA and VAPID keys in their
own protected secrets backup.

Stop all application writers and background cleanup for a consistent
database/media snapshot. Set `CHATTY_BACKUP_QUIESCED=yes` only after they have
stopped. Supply the following settings to the recovery process through its
private environment (it does not load the backend .env):

- `CHATTY_BACKUP_DIR`, `CHATTY_BACKUP_MEDIA_DIR` — existing absolute private directories.
- `CHATTY_BACKUP_DATABASE`, `CHATTY_BACKUP_PORT` — source schema and loopback MySQL port.
- `CHATTY_BACKUP_MYSQL_OPTIONS` — absolute path to a private MySQL option file with a
  `[client]` section, user/password and optional TLS settings. Use a read-only
  backup account with the required dump privileges.
- `CHATTY_MYSQL_BIN`, `CHATTY_MYSQLDUMP_BIN` — optional absolute executable paths.
- `CHATTY_BACKUP_RETENTION_DAYS` — age in days for reporting retention candidates (default 30).

From `backend`, run:

```bash
npm run recovery -- backup
npm run recovery -- verify <backup-id>
npm run recovery -- retention
```

The backup contains individually authenticated AES-256-GCM database and media
artifacts. An encrypted manifest records their SHA-256 digests, sizes and
database references. Publication occurs after verification; interrupted
pending directories require operator review. Retention reports candidates so
operators can preserve the required verified recovery copies.

For a restore rehearsal, provision a separate isolated MySQL instance with an
empty `chatty_restore_test_*` schema and empty private media directory. Set
`CHATTY_RESTORE_DATABASE`, `CHATTY_RESTORE_PORT`,
`CHATTY_RESTORE_MYSQL_OPTIONS`, and `CHATTY_RESTORE_MEDIA_DIR` for that instance.
Run `npm run recovery -- restore <backup-id>`. The tool verifies the entire
backup and rejects populated schemas and the source MySQL server identity.
Restore failures leave the disposable target for inspection. Compare the
restored references, permissions and application schema before considering a
separate authorized production recovery. Keep writers stopped during backup
and any recovery cutover.

For an existing database, run the additive session update from `backend`
before starting the updated API:

```bash
npx prisma db execute --schema prisma/schema.prisma --file prisma/updates/20261205_revoked_sessions.sql
npx prisma generate
```

The update creates the token-revocation table. Existing accounts, chats and
attachments stay in place. New installations get the table from the Prisma
schema. Revocation covers REST, WebSocket and attachment access. Signing out
revokes the current login while other logins remain active.

Use HTTPS and a separate, randomly generated JWT signing key of at least
32 bytes in production. The browser authenticates using the HttpOnly session cookie.
HTTP and socket rate limits are kept per backend instance. The native production
configuration uses one explicit loopback reverse-proxy hop.
Multiple backend instances also need a shared Socket.IO adapter to propagate
room evictions and logout disconnects across instances.

Run `npm run test:security` from `backend` after compiling. It uses the same
dedicated MySQL test schema and frontend dependencies as the attachment suite.

## Native HTTPS production routing

### Local operations monitoring

From the backend host, use direct loopback requests to `/health` (liveness),
`/ready` (dependency readiness), and `/metrics` (aggregate counters, memory,
AI outcomes and worker heartbeats). These routes reject forwarded requests
and Caddy blocks their public paths. Readiness checks MySQL, available private
media storage, the durable job table and both background worker heartbeats.
Probes have a two-second response budget and share short-lived results.
Alert on sustained 503 responses, low storage space, stalled workers,
growing pending/expired leases, or increasing failures. Metrics reset on
process restart; retain structured JSON stdout/stderr through the service
manager with restricted access and rotation. Logs allow only predefined
operational events and bounded fields, excluding request bodies, URLs,
credentials and provider error text. Keep the health collector on the host
or behind an independently authenticated management connection.

### Continuous integration

`.github/workflows/quality.yml` runs locked backend/frontend installs, the
Node test suites against disposable native MySQL schemas, TypeScript checks,
frontend lint, production builds and high-severity dependency audits. It uses
read-only repository permissions and synthetic test credentials; it has no
deployment job. The first GitHub-hosted run is still required to verify the
runner setup and report external npm advisory results.

### Production release and incident runbook

Before a release, require passing hosted CI and dependency audit, provision the
private persistent media volume, install and validate the current additive SQL
updates against a disposable copy, and complete an encrypted database/media
backup and restore rehearsal on separate disposable MySQL servers. Keep the
backup key separate from the backup files. Stop backend writers before the
scheduled backup and set `CHATTY_BACKUP_QUIESCED=yes` only for that verified
quiescent window. Never point the recovery tool at a production schema: it
intentionally accepts only an empty `chatty_restore_test_*` schema on another
MySQL server. Production recovery cutover requires a separately authorized,
operator-run process.

For application rollback, stop writers, retain logs and the current backup,
restore the previous application artifact and leave additive database tables
in place. Do not drop migration tables or remove media during rollback. For a
security incident, close public routing at Caddy, preserve the affected
database, media and restricted service logs, rotate the affected credentials
through the secret manager, and verify sessions and push registrations before
reopening traffic. Keep `/health`, `/ready` and `/metrics` on loopback or an
authenticated management path. Do not include credentials, message content or
private media in incident reports.

Release acceptance also requires a real HTTPS/WSS check through the deployed
Caddy host, external AI and VAPID delivery checks when enabled, cross-network
TURN calls, and physical-device installation, offline and accessibility
checks. Local tests do not establish those external runtime conditions.

The root `Caddyfile` configures a single public HTTPS origin. Caddy forwards
`/api` and `/api/*` directly to Express, including uploads, authenticated media
downloads and push endpoints. It forwards `/socket.io` and `/socket.io/*`
to the same backend for polling and WebSocket upgrades, preserving the query
string when adding the Engine.IO trailing slash. Other requests, including the
PWA worker, manifest and Next.js assets, reach Next.js. The proxy responds with
404 for legacy raw upload paths and internal health/readiness endpoints.
[Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)

### Backend configuration

Set the following values in the private backend environment for this topology.
Keep the database URL, random JWT signing secret and any enabled service
credentials in that environment. Keep `CHATTY_UPLOAD_DIR` in private storage.
The example hostname must be replaced with the actual public DNS hostname.

```env
NODE_ENV=production
PORT=5000
CHATTY_BIND_HOST=127.0.0.1
TRUSTED_PROXY=127.0.0.1
CLIENT_URL=https://chatty.example.com
CHATTY_UPLOAD_DIR=/var/lib/chatty/media
```

Replace the storage directory with the provisioned path on the deployment
host (for example, an existing `D:/ChattyMedia` on Windows).

The backend requires a loopback listener and an explicit matching trusted IP in
production. Caddy is the public-facing proxy on the same host. It overwrites
incoming forwarded headers, and the backend checks the connecting proxy IP, a
single client IP, HTTPS scheme, and the public host on API and Engine.IO
requests. Browser Origin, session and CSRF checks still apply. Local health
checks remain at `http://127.0.0.1:5000/health` and
`http://127.0.0.1:5000/ready`.
The supplied Caddyfile uses IPv4 loopback. For an IPv6-only local backend,
set both backend IP settings to `::1` and change its Caddy upstream to
`[::1]:5000`.

### Frontend configuration

Set `CHATTY_PROXY_MODE=caddy` in the private frontend environment at build time
and runtime, for example in `frontend/.env.production.local`. With this setting,
Next.js delegates public API, media and Socket.IO routing to Caddy, and the
browser continues to use relative same-origin URLs. Leave the mode unset or
set it to `next` for local development with the existing Next.js proxy.
In separate native Node.js services, build the backend and frontend using
their existing `npm run build` commands and start each with `npm start`.
The frontend start command binds to `127.0.0.1` and uses port 3000 by default.
[Next.js CLI](https://nextjs.org/docs/app/api-reference/cli/next)

### Public edge configuration and acceptance

When Caddy is available on the deployment host, set its process environment
variable `CHATTY_PUBLIC_HOST` to the same hostname used in `CLIENT_URL`
(without the scheme or port). Configure DNS and a persistent writable Caddy
data directory, and permit public ports 80 and 443 for HTTPS and certificate
renewal. Keep the Node.js ports 3000 and 5000 and MySQL private using host
firewall rules. Use Caddy directly as the public edge for this configuration.
Any future additional CDN or proxy needs its own trusted-hop design.
[Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https)

Validate the configuration on the target host using
`caddy validate --config Caddyfile --adapter caddyfile` before starting Caddy
there. Confirm that HTTP redirects to HTTPS with a trusted certificate,
unauthenticated API and private media requests are rejected, sign-in uses
Secure/HttpOnly cookies, and Socket.IO polling upgrades to WSS. Check an
authenticated upload and range download, PWA installation/offline behavior,
push delivery, and calling across actual networks. STUN/TURN connectivity
depends on the configured ICE servers. Verify the Node.js ports and raw
storage paths are inaccessible externally. These deployment checks require
the real host, domain and certificate; local routing tests use synthetic
upstreams and proxy metadata.

## Messaging reliability

For an existing database, apply the additive messaging update once from
`backend`, after the security update and before starting the API:

```bash
npx prisma db execute --schema prisma/schema.prisma --file prisma/updates/20261205_message_reliability.sql
npx prisma generate
```

History uses an exclusive message-ID cursor. Reconnection uses a separate
revision cursor to recover sends, edits, deletions, reactions and receipts.
Search uses the same membership check as history. On a send retry,
`clientMessageId` identifies the original send within the account and chat.

One tick means the server accepted the message. Two ticks indicate recipient
delivery and change color when seen. Group indicators require acknowledgements
from the original recipients. Seen receipts apply to messages visible in the
focused conversation.

Drafts and the outgoing queue are stored per account on the current device.
The queue resumes when connectivity returns, including after a reload when
the app can load and authenticate again. A recording stays local until the
user sends it from the preview. Clearing browser storage clears local drafts
and unsent items. Run `npm run test:messaging` with the dedicated test schema
for the messaging regression suite.

## Advanced messaging

For an existing installation, take and verify a private database backup before
applying the additive Milestone 5 update. Apply it after the earlier security
and messaging updates and before starting this version of the API.

```bash
npx prisma db execute --schema prisma/schema.prisma --file prisma/updates/20261205_advanced_messaging.sql
npx prisma generate
```

Forwarded attachments share a stored file. Each forwarded message has its own
membership-checked media URL, and cleanup retains the file while a copy still
uses it. Stars are personal. Both members of a direct chat can manage message
pins and expiration. Group changes to those settings require an admin.

The API processes scheduled messages and expiration while it is running. It
catches up after a restart and checks chat membership and blocking again when
a scheduled message is due. The persistent schedule is marked sent in the
same chat-locked transaction as the message and its push job, when push is
enabled. Concurrent maintenance passes and restarts therefore use the existing
message and schedule state. Disappearing-message timers apply to future sends.
An expired attachment becomes unavailable through its message immediately.

Browser notifications and sounds work while Chatty is open. The browser must
grant notification permission on that device. Stories and statuses support
text and expire after 24 hours. Session management lists active logins.
An older login appears after its next authenticated HTTP request.

Run `npm run test:advanced` from `backend` after generating the Prisma
client and building. Use an isolated `chatty_attachment_test_*` database with
the current schema.

## Voice and video calls

Chatty supports one-to-one voice and video calls with private call history and
group voice and video calls for up to four people. Join from the group header or the
call invitation. Video effects are processed on the device. Captions and
picture-in-picture depend on the browser. [Calling architecture and TURN setup](docs/group-calling.md)
The original [direct-call migration](docs/calling.md) still applies to earlier database versions.
Run `npm run test:calling` from `backend` after building against the current
isolated test schema.

## Useful Backend Routes

```txt
POST   /api/auth/register
POST   /api/auth/login
POST   /api/auth/logout
GET    /api/auth/me
GET    /api/users/search?q=name
PATCH  /api/users/profile
POST   /api/users/block/:userId
DELETE /api/users/block/:userId
GET    /api/chats
POST   /api/chats/direct
POST   /api/chats/group
PATCH  /api/chats/:chatId/pin
PATCH  /api/chats/:chatId/archive
GET    /api/messages/:chatId
GET    /api/messages/:chatId/search
GET    /api/messages/:chatId/sync
POST   /api/messages
POST   /api/messages/:chatId/seen
POST   /api/messages/:chatId/delivered
PUT    /api/messages/:messageId
DELETE /api/messages/:messageId/everyone
POST   /api/messages/:messageId/reactions
POST   /api/uploads
POST   /api/media/session
DELETE /api/media/session
GET    /api/media/messages/:messageId
```

## AI assistant and message tools

AI is optional. In `backend/.env`, choose `CHATTY_AI_PROVIDER=gemini` or `CHATTY_AI_PROVIDER=groq` and set the corresponding API key and model ID. See [backend/.env.example](backend/.env.example) for the variable names. Model access and language quality depend on the configured provider and model. [Gemini API](https://ai.google.dev/api/generate-content) · [Groq API](https://console.groq.com/docs/text-chat)

- Open **AI Assistant** in the workspace navigation. Sending a prompt shares it and up to six recent assistant turns with the named provider. The browser saves up to 30 completed turns per account and offers a clear-history control.
- Open **Voice, files and stickers** inside the assistant. Review a recording before transcribing it and edit the transcript before sending a separate prompt. **Read answer aloud** uses an installed on-device English, Sinhala, or Tamil voice when available. [Local browser speech synthesis](https://developer.mozilla.org/en-US/docs/Web/API/SpeechSynthesisVoice/localService)
- **Describe image** and **Summarize document** support JPEG, PNG, WebP, PDF, and plain text up to 8 MiB with a compatible Gemini model. Select a local file or open the action on an accessible chat attachment. The selected file is shared only after confirmation. [Gemini image input](https://ai.google.dev/gemini-api/docs/image-understanding) · [Gemini document input](https://ai.google.dev/gemini-api/docs/document-processing)
- **Generate sticker** sends a reviewed prompt to the configured optional `GEMINI_IMAGE_MODEL`. Preview and download the result or add it to a private sticker pack. [Gemini image generation](https://ai.google.dev/gemini-api/docs/image-generation)
- Open a text message's actions for **Smart Reply** or **Translate message**. The confirmation shows the single message that will be shared. Reply suggestions go into the draft when selected. Translations display alongside the source and support English, Sinhala, and Tamil.
- **Live translation** shares eligible incoming plain text with the selected provider while the conversation remains open. Turning it off or leaving the chat clears translations. It skips disappearing messages and limits request volume.
- Open **Writing Assistant** next to a typed draft to preview a grammar correction, professional or friendly rewrite, or a shorter, clearer version. Choose **Replace draft** to apply the preview.
- Use **Summarize recent messages** from chat actions or summarize selected text messages. Review the source before sending it. Summaries include key points and action items and retain only the current dialog result.
- For **Meeting summaries**, select the text notes in a group of 2 to 20 members and request consent from the selection toolbar. Tell participants to open **Meeting summaries** from the conversation menu. Each person reviews the same notes and can withdraw their approval. The organizer can generate a private summary once everyone agrees. Editing the notes or changing membership invalidates consent. Requests expire after 30 minutes or a backend restart. The feature summarizes selected notes and keeps call audio private.
- Open **Voice-to-text** on an audio message, choose the spoken language, and confirm sharing the recording. The limit is 5 MiB. Configure an audio-capable Gemini model or use Groq with `GROQ_TRANSCRIPTION_MODEL` (default `whisper-large-v3`). English, Sinhala, and Tamil are available choices. Accuracy and format support depend on the provider and model. [Gemini audio](https://ai.google.dev/gemini-api/docs/audio) · [Groq speech to text](https://console.groq.com/docs/speech-to-text) · [Whisper languages](https://github.com/openai/whisper/blob/main/whisper/tokenizer.py)
- Use **Search by meaning** in the chat search bar. It ranks up to 24 recent loaded text messages after confirmation. Load older messages and use message selection to summarize older text. Chatty makes a stateless request for each meaning-based search and stores no external search index.
- Toggle **Spam warnings** in chat actions. The opt-in setting applies to this account in this browser. Local heuristics check for credential requests, suspicious sign-in links, prize and investment claims, and urgent payment requests. Chatty keeps the content and warning in the browser.

AI uses the existing schema. The selected provider processes the content you share according to its data policy. With the backend compiled, `npm run test:ai` and `npm run test:advanced-ai` use a disposable `CHATTY_TEST_DATABASE_URL` and mocked provider responses.

## Appearance, language and data use

- Open **Profile and settings** to choose Light, Dark, or AMOLED, set an accent color, or switch the core interface between English, Sinhala, and Tamil. The sign-in and account recovery pages also offer a language selector.
- **Low-data mode** shows initials for avatars, skips chat wallpaper and profile covers, and waits for **Load media** before showing chat pictures, videos, and audio players. Document links stay available for download.
- In **Account settings**, choose a notification sound or add a local MP3, WAV, or Ogg file up to 256 KiB. Preview it in the browser. The existing notification sounds switch controls whether incoming messages can play it.
- Appearance and language are saved in this browser. Sound choices and audio files are saved locally for the active account. Some advanced dialogs and server-generated messages still display in English.

## Administration

Apply `backend/prisma/updates/20261210_admin_operations.sql` after the private messaging update. Verify a private database backup and apply the SQL to a disposable copy before updating the existing database. Regenerate the Prisma client and rebuild the backend after updating the schema.

With the compiled backend, run `npm run admin:access -- USER_ID ADMIN` from `backend` to review a role assignment. Add `--apply` to save it. Use `MODERATOR` for report review or `NONE` to revoke administration access. Role changes are recorded under the server operator in the audit log.

- **Moderators** can review, reopen, or dismiss reports. They see the submitted report note and the involved account IDs.
- **Administrators** can also search account records, suspend or restore access, review aggregate activity and storage, see operational errors and AI request outcomes, update service status, and review the durable audit log. Chat and attachment permissions still follow membership.
- Suspending an account ends its sessions and pauses its scheduled messages while retaining its data. Restored accounts sign in again. Maintenance pauses new sends, calls, uploads, and scheduled delivery. Readers can open existing chats and sign in, and current calls can finish.
- System announcements appear in the chat workspace and the public service status endpoint. Server error entries and hourly AI request outcomes are held in memory on the running server. The AI counters count HTTP request outcomes and leave provider billing details to the provider.

With the backend compiled, `npm run test:admin` verifies permission boundaries and maintenance against the disposable `CHATTY_TEST_DATABASE_URL`.

## Install Chatty

Open Chatty over HTTPS on your device. Localhost also supports the service worker during development. In **Profile and settings**, choose **Install Chatty**. Chromium browsers can offer the native installation prompt when the site meets their criteria.

- On **Android**, use the browser’s install prompt or its installation menu.
- On **iPhone or iPad**, open Chatty in Safari and use **Share**, then **Add to Home Screen**.
- On **Windows**, install Chatty from Microsoft Edge or another Chromium browser with app installation support.
- On **macOS**, use the browser’s app installation action. In supported Safari versions, choose **File**, then **Add to Dock**. [PWA installation and browser support](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable)

Choose **Update and reload** when an application update is ready. If the server is unreachable, Chatty uses a cached public chat shell or a local fallback page. The worker caches the anonymous shell, fallback, icons, and public build assets while keeping sign-in and API responses out of Cache Storage.

### Use Chatty offline

- Set up offline storage under **Profile and settings** using a separate passphrase. Chatty wraps a device-local encryption key with a key derived from the passphrase. Unlock offline storage after reopening the app. While signed in and online, enable **Keep recent chat history offline** and open the conversations you want to revisit. Chatty keeps up to 50 conversations and 120 loaded messages per conversation.
- Use **Save for offline** in the actions for an eligible attachment up to 5 MiB. Saved media shares a browser-local allowance of 32 MiB. Use **Remove offline copy** to free it. Disappearing messages stay out of saved history and media.
- Drafts, queued messages, and their files persist only in encrypted storage after you unlock it. While it is locked, online sends still work and drafts stay in the current tab. When you reconnect, Chatty checks the session and conversation access before it sends queued messages.
- After upgrading from an older release, sign in again and use **Recover drafts and unsent messages**. Recoverable drafts and queued files are copied into encrypted storage before the old copies are removed. Recovered sends require you to review and retry them. Cached history is rebuilt from the server.
- Sign-out locks offline storage and clears cached conversations and attachment copies. Encrypted drafts and unsent messages remain for recovery after the same account signs in again and unlocks storage. Online sign-out waits for server revocation. Offline sign-out blocks this browser immediately and retries server revocation when Chatty reconnects.

## Web Push notifications

### Schema upgrade and rollback

1. Keep Web Push disabled by leaving all three VAPID settings unset. Confirm the administration update is applied and take a verified database backup. Rehearse the upgrade against a disposable copy of the M17 database.
2. Apply `backend/prisma/updates/20261210_web_push.sql` once, then check that the resulting table, indexes, and foreign key match `backend/prisma/schema.prisma`. If DDL fails partway through, inspect the schema and reconcile it before enabling push or rerunning the update.
3. For M19.4, apply `backend/prisma/updates/20261221_durable_push_jobs.sql` once after M18, while the backend is stopped. It creates the indexed `PushJob` table without changing existing records. Verify schema compatibility on a disposable database before applying the migration to the target database.
4. Generate the Prisma client from the current schema and rebuild the backend. Verify logout, device revocation, password reset, MFA changes, account deletion, and suspension before enabling push. These operations support the M17 schema while push is disabled. When the push table exists, they still remove the affected subscriptions with push disabled.

For rollback, unset all three VAPID settings and restart the backend instances to stop push delivery. Roll back the application first and leave the additive tables in place. Keep the current account and session records so completed revocations stay effective. Pending M19.4 jobs retain their original expiration and can be skipped when push is disabled. Removal of the subscription table requires users to enable push again after it is recreated.

Set all three VAPID variables in `backend/.env` using a `mailto:` or `https:` contact subject and a matching P-256 keypair (for example via `npx web-push generate-vapid-keys`):

```env
CHATTY_VAPID_SUBJECT=mailto:push@example.com
CHATTY_VAPID_PUBLIC_KEY=...
CHATTY_VAPID_PRIVATE_KEY=...
```

- Open **Profile and settings → Account settings → Push notifications** and select **Enable push on this browser**. Each account may register up to eight active browser subscriptions, scoped to the current authenticated session.
- **Privacy defaults**: Message previews are disabled by default (`Open Chatty to read your message.` / `Open Chatty to answer.`), and push titles stay generic without exposing sender names or chat titles to third-party push relays. Disappearing messages, attachments, and structured messages never include text excerpts even when previews are enabled.
- **Per-account isolation and rotation**: The browser stores recovery settings in IndexedDB for the authenticated session. Signing out, revoking a session, resetting a password, changing MFA, suspending an account, or switching accounts isolates or removes the subscription. Rotation keeps the recovery record until an authenticated page can reconcile it on reconnect. The relay’s `404` or `410` removes the stale server row. A browser enrolled before recovery settings were stored needs one successful sync while its server row exists to enable automatic recovery.
- **Safe deep links**: Selecting a push notification navigates to `/chat?open=<chatId>&via=message` or `/chat?open=<chatId>&via=call` only when the local device matches the target subscription, and preserves the destination across `/login` if authentication is required.

### Durable delivery and retry worker

The backend stores push work in MySQL using `PushJob`. New message outbox
entries commit atomically with messages, including scheduled and forwarded
messages. Live call invites enqueue work for their original recipients.
Expansion pages through eligible subscriptions in batches of 120 and
transactionally stores individual device jobs and the next cursor. Deterministic
job IDs suppress repeated enqueueing and repeated expansion pages.

The native worker claims rows by conditional database updates, runs at most
six work items concurrently per instance, and leases claimed rows for 30
seconds. It renews the lease before relay transmission. An expired lease
returns to eligibility until the attempt limit is reached. Restarting the
backend resumes eligible pending work. Graceful shutdown stops claiming and
waits for in-flight work before disconnecting Prisma.

Transient network failures and relay 408, 429 and 5xx responses receive up to
three total attempts with exponential backoff and jitter. A relay's
`Retry-After` is respected within the notification deadline. Permanent
responses are terminal, and 404/410 responses remove the matching stale
registration using conditional deletion. Message jobs expire after at most
two minutes, or earlier for disappearing messages. Call jobs expire at the
invite deadline. Independent device jobs allow healthy devices to proceed
while another device waits for retry. [Web Push protocol](https://www.rfc-editor.org/rfc/rfc8030.html)

Each delivery resolves the current subscription and verifies its registration
fingerprint, VAPID generation, account and session validity, original
recipient's membership, blocking, mute state and notification preferences.
Message visibility and preview content are read again for every attempt.
The live signaling state is still process-local, so a call invite whose call
ended or disappeared on restart is skipped. Use one native backend instance
for call signaling and its push worker.

Jobs retain only identifiers, a registration fingerprint, timestamps, cursor,
attempt count and a bounded status/failure code. Endpoints, encryption
credentials, tokens and private message content stay in their existing
protected sources. Expired work and exhausted leases become terminal;
periodic bounded cleanup deletes terminal rows after 24 hours. When VAPID is
disabled, new jobs are omitted and existing jobs are skipped or expire.

Relay submission is at-least-once within the retry and expiration limits.
A crash after a relay accepts a notification but before the success update
can cause another submission. The stable relay topic and existing device
notification IDs help suppress duplicate presentation. Recipient changes can
also race with an already submitted notification. The worker cannot guarantee
delivery by the relay or OS, and the schedule transaction prevents duplicate
message creation independently of notification retries.

To verify the migration and worker on an isolated MySQL instance, apply the
additive SQL to its disposable schema, generate Prisma and build the backend.
With `CHATTY_TEST_DATABASE_URL` set to that disposable
`chatty_attachment_test_*` schema, run `npm run test:push-recovery` and
`npm run test:push` sequentially. These tests use synthetic accounts and
mocked relay delivery.

### Browser and OS limitations

- **Android (Chrome, Edge, Firefox)**: Web Push works in supported browsers and installed PWAs over HTTPS once site notification permission is granted. Background delivery can be delayed or batched when OS battery optimization or Doze mode restricts background network access.
- **iOS and iPadOS (Safari 16.4+)**: Web Push is only available when Chatty is installed to the Home Screen (**Share → Add to Home Screen**) and launched from that Home Screen icon. Standard Safari browser tabs do not expose `PushManager` or `Notification` for Web Push.
- **Desktop (Windows, macOS, Linux)**: Requires a secure context (HTTPS, or `localhost` in local development) and granted browser notification permission. Delivery and wake behavior depend on OS notification settings (such as Windows Focus Assist or macOS Notification Center / Focus modes) and whether the browser or OS push service is permitted to run in the background.

Run `npm run test:push` from `backend` after compiling against a disposable `CHATTY_TEST_DATABASE_URL` schema.

## Account protection

Apply the three additive account updates in this order after the call history update. Back up the database first, validate against a disposable copy, and check the schema for drift afterward.

1. `backend/prisma/updates/20261207_account_recovery.sql`
2. `backend/prisma/updates/20261207_account_mfa.sql`
3. `backend/prisma/updates/20261207_account_privacy.sql`

- Configure `CHATTY_MAIL_API_KEY` and `CHATTY_MAIL_FROM` in the backend for verification and password-reset links. Set `CLIENT_URL` to the public HTTPS app origin. Use a verified sender. Password recovery is available for verified addresses and retains existing second-factor requirements. [Email delivery API](https://resend.com/docs/api-reference/emails/send-email)
- Configure `CHATTY_MFA_ENCRYPTION_KEY` as a stable 32-byte base64url secret. Include it in a protected secrets backup with restricted access. Users save recovery codes before enabling MFA. Password resets, enabling MFA, and disabling MFA sign out existing devices.
- Account settings show recent sign-ins and warn active sessions about an unfamiliar browser. Browser identification uses the user-agent string as a signal and does not store IP addresses. The profile visibility setting opts out of people search. Other accounts receive no email address in search and conversation payloads.
- Account export includes authorized account data and the user’s own visible sent text. Account deletion removes credentials, profile details, group memberships, stories and personal settings. Shared messages and attachments remain available to their other participants with deleted-account attribution. Reports persist the selected target reference, reason and optional note for later moderation.

Run `npm run test:accounts` from `backend` after building against a disposable MySQL schema. See [Chatty master roadmap](CHATTY_MASTER_ROADMAP.md) and [E2EE threat model](docs/e2ee-threat-model.md).

## Contacts, stories, and communities

Apply `backend/prisma/updates/20261207_social_contacts.sql` after the account updates. Back up the existing database first, validate the migration against disposable MySQL, and regenerate the Prisma client.

- Choose a unique username in your profile. Share the contact link or QR code and manage incoming requests from Contacts. People who disable discovery are hidden from username, name, and email search.
- Share a photo, video, or text story for 24 hours with people you share a conversation with, your close friends, or only yourself. Story viewers and their reactions are visible to the author. Profile covers and story media use authenticated application routes.
- Find Communities under Groups. Public communities are listed for signed-in users and private communities require an invitation from a contact. Community members can join public channels, while private channels require a channel admin to add them. Only channel admins can post. Community admins can remove members and manage bans.

Run `npm run test:social` from `backend` after building against a disposable MySQL schema.

## Advanced messaging

Apply `backend/prisma/updates/20261207_private_messaging.sql` after the social updates. Back up the database, verify the migration on disposable MySQL, and regenerate the Prisma client.

- Use Folders to organize your chats across devices. Group admins can grant members permission to post, add members, or pin messages. Choose a group member from the composer or type their username to mention them.
- Edit history is off by default. When enabled it is visible only to the author and keeps up to 20 prior versions per message for up to 30 days. Disabling it or deleting the message clears the saved versions.
- Attach GIFs from your device, create custom sticker packs, and attach files to scheduled messages. Scheduled files remain private until delivery. The optional optimization selector can reduce large JPEG or PNG photos and short videos locally. Video optimization sends the original when browser capture or recording is unavailable or the result is larger. [MDN media capture compatibility](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/captureStream)
- Chat backups contain a selected conversation and date range. Files are optional. Chatty skips deleted and disappearing messages. The browser encrypts backups using AES-GCM and derives the key with PBKDF2-SHA-256 at 600,000 iterations. Restore on the same Chatty account and origin to a read-only archive. Store the passphrase securely so you can unlock the backup later. [Web Cryptography API](https://www.w3.org/TR/2017/REC-WebCryptoAPI-20170126/) [OWASP key derivation guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)

From `backend`, compile and run `npm run test:private-messaging` against disposable MySQL.

## Socket.IO Events

```txt
join_chat
send_message
receive_message
typing
stop_typing
mark_seen
message_seen
edit_message
message_edited
delete_message_everyone
message_deleted
user_online
user_offline
chat_updated
```

## Next Features To Add

- Image upload with Cloudinary
- Voice message upload
- Emoji picker package
- Full group chat UI modal
- Message reply UI
- Message reactions UI
- Mobile app using React Native
