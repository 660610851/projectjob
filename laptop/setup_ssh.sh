#!/usr/bin/env bash
# One-time SSH setup on the operator laptop (Linux), so later sessions need no passwords.
# - ~/.ssh/config: hosts "husky-box" (mini PC over the hotspot) and "husky-a200" (Husky onboard PC,
#   reached through the mini PC with ProxyJump, because the laptop has no LAN port)
# - an SSH key (~/.ssh/id_ed25519) if there is none, copied to both machines
# Run as your normal user (no sudo):   bash laptop/setup_ssh.sh
# It asks for the mini PC password, then the Husky password, once. Safe to re-run.
set -euo pipefail

if [[ $EUID -eq 0 ]]; then
  echo "Run as your normal user, not with sudo." >&2
  exit 1
fi

SSH_DIR="$HOME/.ssh"
CONFIG="$SSH_DIR/config"
KEY="$SSH_DIR/id_ed25519"
BEGIN="# >>> husky project (laptop/setup_ssh.sh) >>>"
END="# <<< husky project (laptop/setup_ssh.sh) <<<"

step() { echo; echo "=== $* ==="; }

step "1/3 ~/.ssh/config"
install -d -m 700 "$SSH_DIR"
touch "$CONFIG"
chmod 600 "$CONFIG"
# Drop our previous block (if any), then append the current one.
tmp="$(mktemp)"
awk -v b="$BEGIN" -v e="$END" '$0==b{skip=1} !skip{print} $0==e{skip=0}' "$CONFIG" > "$tmp"
cat >> "$tmp" <<EOF
$BEGIN
Host husky-box
  HostName husky-box.local
  User husky
  ServerAliveInterval 15

Host husky-a200
  HostName 192.168.131.1
  User administrator
  ProxyJump husky-box
  ServerAliveInterval 15
$END
EOF
cat "$tmp" > "$CONFIG"
rm -f "$tmp"
# Hand-added copies of these hosts earlier in the file win over this block.
if awk -v b="$BEGIN" -v e="$END" '$0==b{skip=1} !skip && /^[Hh]ost[ \t]+(husky-box|husky-a200)([ \t]|$)/{found=1} $0==e{skip=0} END{exit !found}' "$CONFIG"; then
  echo "NOTE: $CONFIG also has its own 'Host husky-box' or 'Host husky-a200' block above this one;"
  echo "      ssh uses the first match. Delete the old block if it differs."
fi
echo "Hosts husky-box and husky-a200 written."

step "2/3 SSH key"
if [[ -f "$KEY" ]]; then
  echo "Using the existing key $KEY."
else
  ssh-keygen -t ed25519 -N "" -f "$KEY" -C "$(whoami)@$(hostname) husky laptop"
fi

step "3/3 Copy the key (asks each password once)"
echo "Mini PC (user husky):"
ssh-copy-id -i "$KEY.pub" husky-box
echo "Husky onboard PC (user administrator), through the mini PC:"
ssh-copy-id -i "$KEY.pub" husky-a200

echo
for h in husky-box husky-a200; do
  if ssh -o BatchMode=yes -o ConnectTimeout=10 "$h" true 2>/dev/null; then
    echo "OK  ssh $h works without a password"
  else
    echo "FAIL ssh $h still needs a password or is not reachable" >&2
  fi
done
echo
echo "Next sessions: bash laptop/start_session.sh"
