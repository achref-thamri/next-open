#!/usr/bin/env bash
# Read-only access to Next Open on the server, for monitoring with a key that can't change anything. Run once on the Mac:
#   bash scripts/read-access/install.sh
# - A separate key, ~/.ssh/next_open_read, which the server only lets run no-db-read (one read-only SQL query),
#   no-logs (container logs) and no-backup (the newest nightly backup). It has no passphrase because it can do nothing
#   else.
# - An SSH alias `next-open-read` for that key, added to ~/.ssh/config if missing.
# - The server half (server-setup.sh), sent over your normal `hetzner` alias.
# - A weekly job that copies the newest backup to ~/Backups/next-open (pull-backup.sh).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
key="$HOME/.ssh/next_open_read"
# The server address comes from the `hetzner` alias, so it isn't written in the repo.
host=$(ssh -G hetzner | awk '$1 == "hostname" { print $2 }')

[[ -f $key ]] || ssh-keygen -q -t ed25519 -N "" -C "next-open read-only" -f "$key"

if ! grep -q "^Host next-open-read$" "$HOME/.ssh/config" 2>/dev/null; then
    cat >>"$HOME/.ssh/config" <<CONFIG

# Read-only checks on Next Open: the server only lets this key run no-db-read and no-logs.
Host next-open-read
  HostName $host
  User bot
  IdentityFile $key
  IdentitiesOnly yes
CONFIG
fi

ssh hetzner "bash -s -- '$(cat "$key.pub")'" <"$here/server-setup.sh"

# Sundays 12:30, or at the next wake if the Mac is asleep then.
label=local.next-open.pull-backup
plist="$HOME/Library/LaunchAgents/$label.plist"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Backups/next-open"
cat >"$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key><string>$label</string>
    <key>ProgramArguments</key><array><string>/bin/bash</string><string>$here/pull-backup.sh</string></array>
    <key>StartCalendarInterval</key><dict><key>Weekday</key><integer>0</integer><key>Hour</key><integer>12</integer><key>Minute</key><integer>30</integer></dict>
    <key>StandardOutPath</key><string>$HOME/Backups/next-open/pull.log</string>
    <key>StandardErrorPath</key><string>$HOME/Backups/next-open/pull.log</string>
</dict>
</plist>
PLIST
launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$plist"
echo
echo "Done. Test: echo 'select type, status, started_at from runs order by started_at desc limit 5' | ssh next-open-read no-db-read"
echo "Backups: bash $here/pull-backup.sh now, then weekly into ~/Backups/next-open"
