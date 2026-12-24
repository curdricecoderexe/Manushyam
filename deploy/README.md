# Server setup (VPS)

## 1. Database password (MongoDB authentication)

The API refuses to start in production unless `MONGODB_URI` has a user and password.

**Existing database (currently running without a password):**

1. On the server: `cp deploy/mongo.env.example deploy/mongo.env && chmod 600 deploy/mongo.env`, then fill in two
   different strong passwords (`openssl rand -hex 24`).
2. Back up first: `docker exec manushyam-mongo mongodump --port 27019 --db manushyam --archive --gzip > before-auth.archive.gz`
3. Create the users while the old container is still running: `deploy/mongo-create-users.sh`
4. Turn authentication on: `docker compose -p manushyam -f deploy/docker-compose.server.yml up -d --force-recreate`
   and wait until `docker ps` shows the container as healthy.
5. In the API's environment file set the line the script printed:
   `MONGODB_URI=mongodb://manushyam_app:<MONGO_APP_PASSWORD>@127.0.0.1:27019/manushyam?replicaSet=rs0&authSource=manushyam`
   set `NODE_ENV=production`, then restart the API (`pm2 restart manushyam-api --update-env`) and check
   `curl -s localhost:<PORT>/health`.

**New server:** fill in `deploy/mongo.env`, run the compose command in step 4, then `deploy/mongo-create-users.sh`, then step 5.

## 2. Uploaded images

Admin uploads are saved on this server and served by the API at `/uploads/…`. The storefront on this
VPS serves them through nginx (same domain as the site); on Netlify they are proxied via
`FE/netlify.toml`.

- Set `UPLOAD_DIR=/var/lib/manushyam/uploads` (any folder outside the code checkout) in the API's
  environment file, create it, and make it writable by the user that runs the API.
- The API host is `manushyam.in`. If it is moved, update `APP_URL`, `CORS_ORIGINS`, the nginx
  `server_name`, and the proxy targets in `FE/netlify.toml`.

## 3. Scheduled jobs (cron)

All five jobs are POSTed to the API by `deploy/cron.sh`, which reads `CRON_SECRET` from `BE/.env` and
sends it as `x-cron-secret`. Add these five lines with `crontab -e`:

```
*/5 * * * *  /var/www/Manushyam/Manushyam/deploy/cron.sh cleanup          >> /var/log/manushyam-cron.log 2>&1
*/5 * * * *  /var/www/Manushyam/Manushyam/deploy/cron.sh webhooks-retry   >> /var/log/manushyam-cron.log 2>&1
*/5 * * * *  /var/www/Manushyam/Manushyam/deploy/cron.sh security-detect  >> /var/log/manushyam-cron.log 2>&1
0 * * * *    /var/www/Manushyam/Manushyam/deploy/cron.sh sync-shipments   >> /var/log/manushyam-cron.log 2>&1
15 2 * * *   /var/www/Manushyam/Manushyam/deploy/cron.sh analytics-rollup >> /var/log/manushyam-cron.log 2>&1
```

Make sure `/var/log/manushyam-cron.log` is writable by the user that owns the crontab, or redirect
the output somewhere else.

## 4. Backups

`deploy/backup.sh` dumps the store database and archives the uploads folder into `/var/backups/manushyam`,
keeping 14 days. Add it to the server's crontab (`crontab -e`):

```
30 2 * * * UPLOAD_DIR=/var/lib/manushyam/uploads /var/www/Manushyam/Manushyam/deploy/backup.sh >> /var/log/manushyam-backup.log 2>&1
```

Copy the backups to another machine or cloud storage as well. A backup on the same disk is lost with the disk.
