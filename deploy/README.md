# Deploying CareDayDesk to https://cloud.hatch2web.com/caredaydesk

CareDayDesk runs as **one Node.js process**: it serves the API and the built React app. In front of it, Nginx (or
Apache) on cloud.hatch2web.com forwards everything under `/caredaydesk/` to it, and PostgreSQL stores the data.

```
browser ──https──> Nginx (cloud.hatch2web.com, TLS) ──/caredaydesk/──> Node :4000 ──> PostgreSQL
```

The commands below are for an Ubuntu/Debian server with SSH access. Run them as a normal user with sudo, not as root.

## 1. Install what the server needs (once)

```bash
node -v      # must be v22 or newer
psql --version
```

Missing or too old:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git postgresql
sudo npm install -g pm2
```

## 2. Create the database (once)

```bash
sudo -u postgres psql -c "CREATE USER caredaydesk WITH PASSWORD 'CHOOSE-A-STRONG-PASSWORD';"
sudo -u postgres psql -c "CREATE DATABASE caredaydesk OWNER caredaydesk;"
```

## 3. Get the code (once)

```bash
sudo mkdir -p /var/www && sudo chown $USER /var/www
cd /var/www
git clone https://github.com/hatch-dev/caredaydesk.git
cd caredaydesk
```

## 4. Configure: `server/.env` (once)

```bash
cp server/.env.example server/.env
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"   # copy this into APP_SECRET
nano server/.env
```

Set at least these values:

```ini
NODE_ENV=production
PORT=4000
DATABASE_URL=postgres://caredaydesk:CHOOSE-A-STRONG-PASSWORD@localhost:5432/caredaydesk
APP_SECRET=<the long random string from the command above>

BASE_PATH=/caredaydesk
ADMIN_APP_URL=https://cloud.hatch2web.com/caredaydesk
CLINIC_APP_URL=https://cloud.hatch2web.com/caredaydesk
ROOT_DOMAIN=
TRUST_PROXY=1

# Real email. Without SMTP_HOST, every email (invites, password resets, reminders) is recorded as failed and not sent.
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=...
SMTP_PASS=...
MAIL_FROM="CareDayDesk <no-reply@hatch2web.com>"
SECURITY_ALERT_EMAIL=you@hatch2web.com
```

- SMS and WhatsApp have no provider connected yet: in production those messages are recorded as failed. Invite links
  can still be copied from the clinic's page in the admin panel.
- Leave `ROOT_DOMAIN` empty: clinics are then reached at `https://cloud.hatch2web.com/caredaydesk/clinic/<slug>`.
- If port 4000 is already used by another app on this server, pick another `PORT` and use the same number in the Nginx
  config.
- `chmod 600 server/.env`: it holds the database password and the app secret.

## 5. Install, build, set up the database (once)

```bash
npm ci                    # installs client and server
npm run build             # builds the app under /caredaydesk (reads BASE_PATH from server/.env)
npm run migrate           # creates the tables
npm run admin:create -- --email you@hatch2web.com --name "Your Name"   # prints the first admin's password
```

## 6. Start it and keep it running (once)

```bash
pm2 start deploy/ecosystem.config.cjs
pm2 save
pm2 startup               # prints one sudo command: run it so the app starts again after a reboot
curl http://127.0.0.1:4000/caredaydesk/api/health     # → {"ok":true}
```

## 7. Connect it to cloud.hatch2web.com (once)

**Nginx:** add the two `location` blocks from [`nginx-caredaydesk.conf`](nginx-caredaydesk.conf) inside the existing
HTTPS `server { }` block for cloud.hatch2web.com (usually in `/etc/nginx/sites-available/`), then:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

**Apache instead:** use [`apache-caredaydesk.conf`](apache-caredaydesk.conf).

Open https://cloud.hatch2web.com/caredaydesk/sign-in, sign in with the admin from step 5 and set up two-step
verification.

## Updating to a new version

```bash
cd /var/www/caredaydesk
git pull
npm ci
npm run build
npm run migrate
pm2 restart caredaydesk
```

Take a backup first when the version has new migrations. `047_flow_charts.sql` turns on the PostgreSQL extension
`btree_gist` (it keeps bookings from overlapping). If `npm run migrate` stops with "permission denied to create
extension", run `CREATE EXTENSION btree_gist;` once in the app's database as the `postgres` user, then migrate again.

## Looking after it

| Task | Command |
| --- | --- |
| See the logs | `pm2 logs caredaydesk` |
| Status, memory | `pm2 status` |
| Admin lost their 2FA device | `npm run admin:reset-2fa -- --email them@example.com` |

## Backups

`deploy/backup.sh` backs up the database (`pg_dump`, custom format) and the files (`server/uploads` and the encrypted
patient documents in `server/storage`), checks that both can be read back, and keeps 14 days.
`deploy/restore-test.sh` restores the newest backup into a scratch database once a week, checks it, and drops it.
Both write a status file that the admin panel's **System health** page shows.

Set it up once, as root:

```bash
chmod +x /var/www/caredaydesk/deploy/*.sh
cat > /etc/cron.d/caredaydesk-backup <<'CRON'
30 2 * * * root /var/www/caredaydesk/deploy/backup.sh >> /var/log/caredaydesk-backup.log 2>&1
30 3 * * 0 root /var/www/caredaydesk/deploy/restore-test.sh >> /var/log/caredaydesk-backup.log 2>&1
CRON
echo 'BACKUP_STATUS_FILE=/var/backups/caredaydesk/status.json' >> /var/www/caredaydesk/server/.env
pm2 restart caredaydesk
/var/www/caredaydesk/deploy/backup.sh && /var/www/caredaydesk/deploy/restore-test.sh   # the first run, now
```

The backups are on the same server as the app, so they don't survive losing the server. Copy them somewhere else:
set `OFFSITE_CMD` in the cron line (it gets the two new files as `$1` and `$2`), for example
`OFFSITE_CMD='rclone copy "$1" remote:caredaydesk/ && rclone copy "$2" remote:caredaydesk/'`.

Keep a copy of `server/.env` somewhere safe and apart from the backups: the documents are encrypted with a key made
from its `APP_SECRET`, and can't be opened without it.

### Restoring

Restoring replaces everything in the live database with the backup. Pick the backup (`ls -lt /var/backups/caredaydesk`),
then:

```bash
cd /var/www/caredaydesk
pm2 stop caredaydesk
B=/var/backups/caredaydesk
DB=$B/db-YYYYMMDD-HHMMSS.dump; FILES=$B/files-YYYYMMDD-HHMMSS.tar.gz
runuser -u postgres -- pg_dump --format=custom caredaydesk > $B/before-restore-$(date +%F-%H%M).dump   # a safety copy
runuser -u postgres -- pg_restore --clean --if-exists --no-owner --role=caredaydesk --dbname=caredaydesk < $DB
mv server/uploads server/uploads.before-restore; mv server/storage server/storage.before-restore
tar -xzf $FILES -C server            # puts back uploads/ and documents/ ...
mkdir -p server/storage && mv server/documents server/storage/documents   # ... documents/ goes inside storage/
npm run migrate                      # if the backup is older than the code
pm2 start caredaydesk
```

Check the app, then delete the `.before-restore` folders.
