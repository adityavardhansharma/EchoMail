#!/usr/bin/env bash
# Creates EchoMail's Android release key once and stores it as GitHub repository secrets.
#
# Keep the .jks file and its password somewhere safe (a password manager). Every update must be signed with
# this same key: lose it and phones can't install new versions over the old one.
#
# Usage:
#   mobile/scripts/signing-key.sh              # you type the password
#   mobile/scripts/signing-key.sh --generate   # a random password, saved to ~/.echomail/keystore-password.txt
# A first non-flag argument sets the keystore path (default ~/.echomail/echomail-release.jks).
set -euo pipefail

GENERATE=0
KEYSTORE="$HOME/.echomail/echomail-release.jks"
for arg in "$@"; do
  case "$arg" in
    --generate) GENERATE=1 ;;
    *) KEYSTORE="$arg" ;;
  esac
done
DIR="$(dirname "$KEYSTORE")"
PASSFILE="$DIR/keystore-password.txt"
ALIAS="echomail"

command -v keytool >/dev/null || { echo "keytool not found: install a JDK (17 or newer)."; exit 1; }
command -v gh >/dev/null || { echo "gh not found: install the GitHub CLI and run 'gh auth login'."; exit 1; }

mkdir -p "$DIR"
chmod 700 "$DIR"
umask 077

if [ "$GENERATE" = 1 ]; then
  if [ ! -s "$PASSFILE" ]; then
    # 40 random letters and digits; written straight to a file only you can read.
    head -c 96 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 40 > "$PASSFILE"
  fi
else
  read -r -s -p "Keystore password (12+ characters): " PASSWORD
  echo
  printf '%s' "$PASSWORD" > "$PASSFILE.tmp"
  unset PASSWORD
  mv "$PASSFILE.tmp" "$PASSFILE"
fi

if [ -e "$KEYSTORE" ]; then
  echo "Using the existing key at $KEYSTORE"
else
  echo "Creating a new release key at $KEYSTORE (RSA 4096, valid for 30 years)."
  keytool -genkeypair -keystore "$KEYSTORE" -alias "$ALIAS" -keyalg RSA -keysize 4096 -validity 10950 \
    -storetype PKCS12 -dname "CN=EchoMail, O=EchoMail" \
    -storepass:file "$PASSFILE" -keypass:file "$PASSFILE" > /dev/null
fi

# PKCS12 keystores use the same password for the store and the key.
base64 -w0 "$KEYSTORE" | gh secret set ANDROID_KEYSTORE_BASE64
gh secret set ANDROID_KEYSTORE_PASSWORD < "$PASSFILE"
printf '%s' "$ALIAS" | gh secret set ANDROID_KEY_ALIAS
gh secret set ANDROID_KEY_PASSWORD < "$PASSFILE"

# The certificate fingerprint identifies this key; it shows on every signed build in CI.
keytool -list -keystore "$KEYSTORE" -alias "$ALIAS" -storepass:file "$PASSFILE" | grep -i "SHA-256" || true

if [ "$GENERATE" = 1 ]; then
  echo "Password saved to $PASSFILE. Move it into your password manager, then delete that file."
else
  rm -f "$PASSFILE"
fi
echo "Done. Back up $KEYSTORE: it is the only way to ship updates."
