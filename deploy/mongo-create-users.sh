#!/usr/bin/env bash
# Creates the MongoDB root user and the API's own user from deploy/mongo.env.
# Safe to run more than once: users that already exist are left alone.
#   - Existing database still running WITHOUT authentication: run this first, then recreate the
#     container with docker-compose.server.yml (which turns authentication on).
#   - New install: start the container first (the root user is created on first boot), then run this
#     to add the API user.
set -euo pipefail
cd "$(dirname "$0")"
[ -f mongo.env ] || { echo "deploy/mongo.env is missing (copy mongo.env.example and fill it in)"; exit 1; }
set -a; . ./mongo.env; set +a
for v in MONGO_INITDB_ROOT_USERNAME MONGO_INITDB_ROOT_PASSWORD MONGO_APP_DB MONGO_APP_USERNAME MONGO_APP_PASSWORD; do
  [ -n "${!v:-}" ] || { echo "$v is empty in deploy/mongo.env"; exit 1; }
done

CONTAINER=${CONTAINER:-manushyam-mongo}
run() { docker exec -i -e ROOT_U="$MONGO_INITDB_ROOT_USERNAME" -e ROOT_P="$MONGO_INITDB_ROOT_PASSWORD" -e APP_DB="$MONGO_APP_DB" -e APP_U="$MONGO_APP_USERNAME" -e APP_P="$MONGO_APP_PASSWORD" "$CONTAINER" mongosh --port 27019 --quiet "$@"; }

# Passwords are passed as environment variables, so they never appear on a command line.
if run --eval 'db.adminCommand({ listDatabases: 1 }).ok' >/dev/null 2>&1; then
  echo "Authentication is off: creating the root user."
  run --eval '
    const admin = db.getSiblingDB("admin");
    if (!admin.getUser(process.env.ROOT_U)) admin.createUser({ user: process.env.ROOT_U, pwd: process.env.ROOT_P, roles: ["root"] });'
fi

run --eval '
  const admin = db.getSiblingDB("admin");
  admin.auth(process.env.ROOT_U, process.env.ROOT_P);
  const store = db.getSiblingDB(process.env.APP_DB);
  if (store.getUser(process.env.APP_U)) print("API user already exists.");
  else { store.createUser({ user: process.env.APP_U, pwd: process.env.APP_P, roles: [{ role: "readWrite", db: process.env.APP_DB }] }); print("API user created."); }'

echo
echo "Set this in the API's environment file and restart the API:"
echo "MONGODB_URI=mongodb://${MONGO_APP_USERNAME}:<MONGO_APP_PASSWORD>@127.0.0.1:27019/${MONGO_APP_DB}?replicaSet=rs0&authSource=${MONGO_APP_DB}"
