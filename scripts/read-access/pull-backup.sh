#!/usr/bin/env bash
# Copies the newest nightly backup to this Mac over the read-only key and keeps the last 8, so a lost server doesn't
# take the only backups with it. Run weekly (install.sh schedules it):  bash scripts/read-access/pull-backup.sh
set -euo pipefail
dir="$HOME/Backups/next-open"
keep=8
mkdir -p "$dir"

file="$dir/next-open-$(date +%F).db"
ssh next-open-read no-backup >"$file.tmp"
[[ $(sqlite3 "file:$file.tmp?immutable=1" "pragma integrity_check") == ok ]] || { echo "the copy is not a sound SQLite file" >&2; exit 1; }
newest=$(ls -t "$dir"/next-open-*.db 2>/dev/null | head -n 1 || true)
if [[ -n $newest ]] && cmp -s "$file.tmp" "$newest"; then
    rm -f "$file.tmp"
    if (($(date +%s) - $(stat -f %m "$newest") > 36 * 3600)); then
        echo "the server's newest backup is the same as $newest: its nightly backups have stopped" >&2
        exit 1
    fi
    echo "already have the newest backup: $newest"
    exit 0
fi
mv "$file.tmp" "$file"
ls -t "$dir"/next-open-*.db | tail -n +$((keep + 1)) | xargs rm -f
echo "saved $file ($(du -h "$file" | cut -f1))"
