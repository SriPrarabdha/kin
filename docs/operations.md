# Operations

## Backup and restore (required before any hosted pilot)

```bash
# backup (custom format, compressed)
docker compose exec -T db pg_dump -U kin -d kin -Fc > kin-$(date +%F).dump
# restore into an isolated database first, never over production
docker compose exec -T db createdb -U kin kin_restore_test
docker compose exec -T db pg_restore -U kin -d kin_restore_test --no-owner < kin-YYYY-MM-DD.dump
docker compose exec -T db psql -U kin -d kin_restore_test -c "select count(*) from shopping_requests"
```

Destructive volume deletion is never part of normal setup.

## Logs and privacy

Pino JSON logs with redaction (transcripts, addresses, tokens, cookies). Each turn logs model name,
interpreter fallback, latency and intent kinds only. Audit events record who changed a policy and who
approved which snapshot. Raw audio is never stored.

## Health

* `GET /api/v1/health/live` — process liveness
* `GET /api/v1/health/ready` — database and schema reachable, outbox not backed up for 30 s (worker
  draining), Piper voices installed

## Shutdown

The worker stops claiming jobs on SIGTERM, lets pg-boss finish in-flight work for up to 15 s, and leaves
any uncertain checkout to reconciliation. It never assumes the last retailer request failed.
