# CtrlCV

CtrlCV is a temporary, login-free chat service for quickly exchanging messages
and files between devices. Create a session on one device, then join from another
device with the session code and 8-digit encryption key or by scanning the QR code.
Private-key access is enabled by default; hosts can create a code-only session
when they prefer connecting with just the session code.

Live service: [https://ctrlcv.net](https://ctrlcv.net)

## Key Features

- No account or login required
- Session code, QR code, and full invitation-link sharing
- Editable device names and per-browser sender identification
- Browser-side AES-GCM encryption for messages and files
- In private-key mode, the key is kept in the URL fragment (`#key=...`) and is not sent to
  or stored on the server
- File transfer without extension restrictions, with parallel encrypted downloads
- Enter to send selected attachments; download all chat files as one ZIP
- Adaptive attachment limit based on available server storage, up to 10 GB
- Automatic deletion 2 hours after session creation or the most recent message
- Anonymous usage events and daily aggregate statistics without message content
- One responsive interface for all devices
- Privacy Policy and Terms of Service pages

Use **Copy link** to share the full connection URL. Private-key links include
the key in `#key=...`; code-only links include only the session code. Manual
**Join** is enabled once a session code is entered, and checks for a private key
when connecting to a protected session. Help icons show details on hover or tap.
QR codes and copied links open the same interface on every device. Existing
`/mobile` links redirect to it while preserving the session code and key.
On small screens, the QR panel starts collapsed, showing only the session code,
expiration timer, and a copy-link button. Tap **QR** to show or hide connection
settings. Toggling the panel preserves the session and message draft. On large
screens, the panel stays expanded.

Select a file, then press **Enter** or click Send. **Shift+Enter** inserts a newline
in text messages. **Download all** saves the files and images currently in the chat
as one ZIP, preserving their contents and giving duplicate names unique suffixes.

Downloads use direct file saving when available and fall back to a normal browser
download when a mobile browser denies access. Large downloads can use temporary
private browser storage; those temporary decrypted files are removed after ten
minutes (stale files after an interrupted download are cleaned on the next use).
Available device storage and browser limits still apply. Browsers without either
direct or temporary file storage use a 512 MB memory fallback limit; download
smaller files separately if a ZIP exceeds that limit. Decryption and ZIP creation
happen in the browser; the server continues to store encrypted files only.

## Privacy Model

Message content and attachments are encrypted in the sender's browser and
decrypted in the recipient's browser. The server stores only encrypted message
content and encrypted file blobs.

In the default private-key mode, the 8-digit encryption key must be shared
separately or through the full QR or invitation link.
Anyone who has both the session code and encryption key can access the session
until it expires.

Code-only mode encrypts data with a key derived from the session code. Anyone
who knows the code, including the server, can derive that key and read the data.
Changing the access-mode switch creates a new session; it does not re-encrypt
existing messages or files. The previous session remains available until expiry.

Operational metrics do not contain message content. Raw usage events use a hashed
session identifier and are deleted after 30 days, while date-level aggregate
statistics may be retained longer.

## Tech Stack

- Next.js 15 and React 19
- TypeScript
- Tailwind CSS
- Oracle Autonomous Database
- Oracle Database Scheduler
- Node.js and PM2
- Nginx

## Local Setup

### 1. Install the project

The private submodule contains environment settings, the Oracle wallet, and the
local encrypted-upload directory. Access to that repository is required.

```bash
git clone --recurse-submodules <repository-url>
cd ctrlcv
npm install
```

For an existing clone:

```bash
git submodule update --init --recursive
```

### 2. Configure environment variables

Create `ctrlcv_private/.env.local` and configure:

```env
ORACLE_USER=
ORACLE_PASSWORD=
ORACLE_CONNECT_STRING=
ORACLE_WALLET_DIR=
ORACLE_WALLET_PASSWORD=
USAGE_HASH_SECRET=
DB_KEEPALIVE_SECRET=
UPLOAD_TOKEN_SECRET=
```

Never commit this file or the Oracle wallet to the public repository.

### 3. Initialize the database

Run the SQL files against the target Oracle database in this order:

```text
scripts/schema.sql
scripts/schema_attachments.sql
scripts/schema_usage.sql
scripts/function_generate_code.sql
scripts/procedure_cleanup.sql
scripts/procedure_usage_cleanup.sql
scripts/scheduler_cleanup.sql
scripts/scheduler_usage_cleanup.sql
```

The cleanup job runs every 10 minutes. Expired attachment metadata and encrypted
files are also removed by the application cleanup flow.

For an existing database, run `scripts/migration_session_access.sql` before
deploying code-only session support. It adds `sessions.requires_key` and keeps
existing sessions in private-key mode. The migration is safe to run again.

### 4. Start development

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

Run automated tests with Node.js 24:

```bash
npm test
```

## Production

Commit and push local changes before updating the server. Run deployment
commands from the project directory shown as `exec cwd` in `pm2 show ctrlcv`.

Before the first deployment of code-only sessions, apply
`scripts/migration_session_access.sql` to the target Oracle database using your
SQL client. Skip this step if it has already been applied.
The unified interface and collapsible QR panel need no additional database changes.

For file streaming, use `deploy/nginx-file-transfer.conf` inside the CtrlCV TLS
server block, replacing any existing file location. Do not use a trailing-slash
`location /api/files/` prefix: Nginx and Next.js can redirect `/api/files` back and
forth. After proxy or application changes, verify the public upload-limit endpoint:

```bash
node scripts/check-upload-limit.mjs https://www.ctrlcv.net
```

Update an existing PM2 deployment:

```bash
git pull --ff-only &&
git submodule update --init --recursive &&
npm ci &&
pm2 stop ctrlcv &&
npm run build &&
pm2 restart ctrlcv --update-env &&
pm2 save
```

The service is paused during the build to avoid serving mixed Next.js build
assets. The chained commands stop on failure; only restart after a successful
build.

Check that the restarted server responds:

```bash
curl --retry 5 --retry-connrefused --retry-delay 2 -I http://127.0.0.1:3000
```

If the PM2 process does not exist yet, use these commands after installation
and database setup:

```bash
npm ci &&
npm run build &&
pm2 start npm --name ctrlcv -- run start &&
pm2 save
```

## Oracle Keepalive

An Oracle scheduler job runs maintenance inside the database, but an external
connection is still required to prevent an Always Free Autonomous Database from
being paused due to inactivity.

The protected endpoint below opens a real Oracle connection, executes a small
query, and removes expired encrypted upload files from local storage:

```text
GET /api/db-keepalive
Authorization: Bearer <DB_KEEPALIVE_SECRET>
```

Example Ubuntu crontab entry:

```cron
*/10 * * * * curl -fsS -H "Authorization: Bearer YOUR_SECRET" http://127.0.0.1:3000/api/db-keepalive >/dev/null 2>&1
```

## Adaptive Upload Limits

The attachment limit is recalculated from the free space in the upload volume:

```text
max(10 MB, min(10 GB, (free space - 5 GB reserve) / 3))
```

The server limit falls back to 10 MB when free space is 5 GB or less. The client
refreshes the current limit every 30 seconds, and the server verifies it again
when an upload starts and before writing every encrypted chunk. In this fallback
tier, at least 10 MB of disk space is still kept free.

While capacity is loading or unavailable, the client does not invent a 10 MB
limit. It shows the lookup status and lets the upload API enforce actual capacity.

| Free space | Approximate maximum file size |
| --- | ---: |
| 35 GB or more | 10 GB |
| 20 GB | 5 GB |
| 10 GB | 1.7 GB |
| 6 GB | 341 MB |
| 5 GB or less | 10 MB |

## Recent Updates

### 2026-12

- Kept long filenames within chat cards and attachment previews, with ellipsis and full-name hover text
- Fixed downloads when mobile browsers reject file-system access, with browser-download and temporary-storage fallbacks
- Enabled Enter to send selected attachments while preserving Shift+Enter and IME input
- Added one-click ZIP download of all chat files and images, including duplicate filename handling

### 2026-10

- Fixed upload-limit lookup redirects and removed the misleading client-side 10 MB fallback
- Unified the CtrlCV interface across devices, preserving existing `/mobile` invitation links
- Added a collapsible QR panel on small screens with session code, expiry, and link-copy controls
- Added editable device names and per-browser sender identification for messages and files
- Added optional code-only sessions with private-key access enabled by default
- Added three-chunk parallel downloads with ordered writes, retries, and cancellation on failure
- Replaced separate code/key copy buttons with one full invitation-link button
- Enabled Join with a session code regardless of key input length
- Reduced on-screen text with hover/tap help icons

### 2026-09

- Removed the existing file extension restrictions
- Added a live session expiration countdown to desktop and mobile chat views
- Reset session and attachment expiration to 2 hours whenever a message is sent
- Added adaptive attachment limits based on free space in the upload volume
- Displayed the current attachment limit to desktop and mobile users and refreshed it every 30 seconds
- Added encrypted 8 MB chunk uploads for files up to 10 GB
- Added per-chunk retry and upload/download progress indicators
- Added signed upload and download tokens to avoid a database query for every chunk
- Added direct-to-disk decrypted downloads for large files in Chrome and Edge
- Reserved 5 GB during normal operation and limited each upload to 10 MB when free space is 5 GB or less
- Rechecked available disk space when an upload starts and before each encrypted chunk is written
- Kept interrupted encrypted uploads under the existing session expiration cleanup policy

### 2026-08

- Added drag-and-drop attachment selection in desktop and mobile chat views
- Added clipboard image paste support in the message input
- Added confirm-before-send previews for every supported attachment
- Added image thumbnails and file name/size details before sending
- Added controls to remove a selected attachment before sending
- Added downloads for decrypted images using their original file names

### 2026-07

- Added browser-side encryption for messages and attachments
- Added an 8-digit encryption key and QR fragment-based key sharing
- Added manual session joining with session code and encryption key
- Added encrypted image and file uploads with a 10 MB limit
- Added HWP and HWPX upload support
- Added automatic cleanup for expired and orphaned upload files
- Added anonymous usage events and daily aggregate statistics
- Added Privacy Policy and Terms of Service pages
- Added an authenticated external Oracle keepalive endpoint

## Security Notes

- Serve the production site only over HTTPS.
- Keep `ctrlcv_private`, environment files, wallets, and secrets private.
- Rotate `DB_KEEPALIVE_SECRET` and `USAGE_HASH_SECRET` if either is exposed.
- Do not log decrypted messages, file contents, or encryption keys.

## License

No open-source license has been specified. All rights are reserved unless a
license is added later.
