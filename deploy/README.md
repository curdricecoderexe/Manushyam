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
   then restart the API and check `curl -s localhost:<PORT>/health`.

**New server:** fill in `deploy/mongo.env`, run the compose command in step 4, then `deploy/mongo-create-users.sh`, then step 5.

## 2. Uploaded images

Admin uploads are saved on this server and served by the API at `/uploads/…`. The storefront (Netlify) proxies
`/uploads/*` to `https://api.manushyam.com/uploads/*` (see `FE/netlify.toml`).

- Set `UPLOAD_DIR=/var/lib/manushyam/uploads` (any folder outside the code checkout) in the API's environment
  file, create it, and make it writable by the user that runs the API.
- If the API host isn't `api.manushyam.com`, change it in `FE/netlify.toml` too.

## 3. Scheduled jobs

The API's housekeeping runs only when something calls it. Without these calls, stock held by unpaid orders is
never released, shipment statuses don't update, failed webhooks aren't retried and the security detector
doesn't run. `CRON_SECRET` (at least 24 characters) must be set in the API's environment file; with it unset
the endpoints answer 404.

`deploy/cron.sh` reads `CRON_SECRET` and `PORT` from `~/manushyam-server.env` (or `ENV_FILE`) and calls the API
on 127.0.0.1. Add to the crontab of the user that owns that file (`crontab -e`):

```
*/5 * * * * /path/to/Manushyam/deploy/cron.sh cleanup >> /var/log/manushyam-cron.log 2>&1
*/5 * * * * /path/to/Manushyam/deploy/cron.sh webhooks-retry >> /var/log/manushyam-cron.log 2>&1
*/5 * * * * /path/to/Manushyam/deploy/cron.sh security-detect >> /var/log/manushyam-cron.log 2>&1
7 * * * *   /path/to/Manushyam/deploy/cron.sh sync-shipments >> /var/log/manushyam-cron.log 2>&1
15 1 * * *  /path/to/Manushyam/deploy/cron.sh analytics-rollup >> /var/log/manushyam-cron.log 2>&1
```

## 4. Backups

`deploy/backup.sh` dumps the store database and archives the uploads folder into `/var/backups/manushyam`,
keeping 14 days. Add it to the server's crontab (`crontab -e`):

```
30 2 * * * UPLOAD_DIR=/var/lib/manushyam/uploads /path/to/Manushyam/deploy/backup.sh >> /var/log/manushyam-backup.log 2>&1
```

Copy the backups to another machine or cloud storage as well. A backup on the same disk is lost with the disk.
