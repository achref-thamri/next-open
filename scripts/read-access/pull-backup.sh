#!/usr/bin/env bash
# Copies the newest nightly backup to this Mac over the read-only key and keeps the last 8, so a lost server doesn't
# take the only backups with it. install.sh runs it hourly:  bash scripts/read-access/pull-backup.sh
# With a healthchecks.io URL in ~/Backups/next-open/.ping-url, each copy reports success or failure there.
# It copies only once the newest copy here is 6 days old, so a Mac that was off or asleep catches up when it's on,
# and a dropped connection is retried the next hour instead of reporting a failure.
set -euo pipefail
dir="$HOME/Backups/next-open"
keep=8
mkdir -p "$dir"
ping_url=$(cat "$dir/.ping-url" 2>/dev/null || true)
report() { [[ -z $ping_url ]] || curl -fsS -m 10 --retry 3 -o /dev/null "$ping_url$1" || true; }
trap 'report /fail' ERR

file="$dir/next-open-$(date +%F).db"
if [[ -n $(find "$dir" -name 'next-open-*.db' -mtime -6) ]]; then
    exit 0
fi
if ! ssh -o ConnectTimeout=30 -o ServerAliveInterval=15 -o ServerAliveCountMax=4 next-open-read no-backup >"$file.tmp"; then
    rm -f "$file.tmp"
    echo "$(date '+%F %R') copy failed, trying again in an hour" >&2
    exit 1
fi
if [[ $(sqlite3 "file:$file.tmp?immutable=1" "pragma integrity_check") != ok ]]; then
    echo "the copy is not a sound SQLite file" >&2
    report /fail
    exit 1
fi
newest=$(ls -t "$dir"/next-open-*.db 2>/dev/null | head -n 1 || true)
if [[ -n $newest ]] && cmp -s "$file.tmp" "$newest"; then
    rm -f "$file.tmp"
    if (($(date +%s) - $(stat -f %m "$newest") > 36 * 3600)); then
        echo "the server's newest backup is the same as $newest: its nightly backups have stopped" >&2
        report /fail
        exit 1
    fi
    echo "already have the newest backup: $newest"
    report ""
    exit 0
fi
mv "$file.tmp" "$file"
ls -t "$dir"/next-open-*.db | tail -n +$((keep + 1)) | xargs rm -f
echo "saved $file ($(du -h "$file" | cut -f1))"
report ""
