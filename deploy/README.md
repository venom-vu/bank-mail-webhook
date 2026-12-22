# Deployment

This folder is for deployment notes and host-specific files. The service is a single container with one volume.

## Rules for every deployment

- **Run exactly one instance.** Two instances would read the same mailbox and share one SQLite file. If your platform starts the new container before stopping the old one (rolling update), turn that off.
- **Keep the data volume** (`/app/data`). It holds the mailbox position and the database. Losing it means the position is re-initialised (only new mail is processed again) and delivery history is lost.
- **Never commit** `config.yml` or `.env`; both are git-ignored.
- The webhook URL must be reachable **from the container**: use the receiver's public `https://` address, or its service name on the same Docker network. `localhost` is the container itself; `host.docker.internal` exists only on Docker Desktop.

## Docker Compose (recommended)

The root [`docker-compose.yml`](../docker-compose.yml) mounts `config.yml` read-only, reads secrets from `.env` and stores data in the `bmw-data` volume. The container runs as an unprivileged user with a read-only root filesystem, no capabilities and `no-new-privileges`.

```sh
docker compose up -d
docker compose logs -f
docker compose exec bmw node dist/cli.js txns
```

### Upgrade

```sh
git pull
docker compose up -d --build
```

Database migrations run automatically at start.

### Back up

The database is a SQLite file in the `bmw-data` volume (`/app/data/bmw.sqlite`). Stop the service before copying it so the write-ahead log is flushed into the file. Replace `<project>` with your Compose project name (see `docker volume ls`):

```sh
docker compose stop bmw
docker run --rm -v <project>_bmw-data:/data -v "$PWD":/backup busybox cp /data/bmw.sqlite /backup/
docker compose start bmw
```

It contains payer descriptions (names may appear), so store backups privately.

## Hosts without file mounts

Platforms that build from a git repository (no `config.yml`, no `.env` in the repo) can pass the whole configuration as an environment variable.

1. Write your config (see [`config.example.yml`](../config.example.yml)) with secrets written literally.
2. Encode it:
   ```sh
   base64 -i config.yml | tr -d '\n'      # macOS / Linux
   ```
3. Set the result as the runtime, secret environment variable `BMW_CONFIG_B64`. Base64 avoids problems with newlines, `$` and quotes in a panel's text field. Alternatively set `BMW_CONFIG_YAML` to the plain text.
4. Provide a compose file or service definition that sets that variable, mounts a persistent volume at `/app/data`, and builds from the repository `Dockerfile`:

   ```yaml
   services:
     bmw:
       build: .
       restart: unless-stopped
       environment:
         BMW_CONFIG_B64: ${BMW_CONFIG_B64:?set BMW_CONFIG_B64 to the base64 of your config.yml}
       volumes:
         - bmw-data:/app/data
       read_only: true
       tmpfs:
         - /tmp
       cap_drop: [ALL]
       security_opt:
         - no-new-privileges:true

   volumes:
     bmw-data:
   ```

Notes:

- Inline config takes precedence over `BMW_CONFIG` (a file path). The CLI reads the same variables: run `node dist/cli.js txns` from the container's terminal.
- Changing the variable needs a restart; the config is read once at start.

## Without Docker

Requires Node **26.15.1** and pnpm **12**.

```sh
pnpm install --frozen-lockfile
pnpm build
node dist/main.js config.yml
```

Run it under a process supervisor (for example systemd with `Restart=always`) as an unprivileged user, with the database directory writable only by that user.
