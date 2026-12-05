#!/bin/sh
# Update this VideoTune folder to the latest GitHub release (macOS and Linux).
#
# Downloads the release zip, checks it against the release's SHA256SUMS, and
# copies its files over this folder. Chrome picks the new files up when you
# reload the extension. Run "Update VideoTune.command" on a Mac, or
# `sh update/update.sh` on Linux.
#
# Everything runs inside main(), and the whole script is read before main()
# starts, so replacing this file during the update is safe.

REPO="ansh-shah/videotune"

say() { printf '%s\n' "$*"; }
fail() { say "Update failed: $*" >&2; exit 1; }

manifest_value() {
  # $1 = manifest path, $2 = key. Reads a top-level "key": "value" string.
  sed -n "s/^[[:space:]]*\"$2\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$1" | head -n 1
}

# Prints -1, 0 or 1 when version $1 is lower than, equal to or higher than $2.
compare_versions() {
  a="$1" b="$2"
  while [ -n "$a" ] || [ -n "$b" ]; do
    x="${a%%.*}" y="${b%%.*}"
    [ "$x" = "$a" ] && a="" || a="${a#*.}"
    [ "$y" = "$b" ] && b="" || b="${b#*.}"
    x="${x:-0}" y="${y:-0}"
    if [ "$x" -lt "$y" ]; then echo -1; return; fi
    if [ "$x" -gt "$y" ]; then echo 1; return; fi
  done
  echo 0
}

sha256_of() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1
  elif command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else return 1
  fi
}

main() {
  dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd) || fail "could not find the VideoTune folder."
  manifest="$dir/manifest.json"

  [ -f "$manifest" ] && [ "$(manifest_value "$manifest" name)" = "VideoTune" ] ||
    fail "$dir does not look like a VideoTune folder."
  if [ -e "$dir/.git" ]; then
    fail "$dir is a git checkout. Update it with git instead, so your work isn't overwritten."
  fi
  for tool in curl unzip; do
    command -v "$tool" >/dev/null 2>&1 || fail "this needs '$tool'. Install it and run the update again."
  done

  current=$(manifest_value "$manifest" version)
  say "Installed: VideoTune $current"
  say "Checking GitHub for the latest release..."

  latest_url=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest") ||
    fail "could not reach GitHub."
  tag="${latest_url##*/}"
  case "$tag" in
    v[0-9]*.[0-9]*.[0-9]*) ;;
    *) fail "GitHub did not return a release version (got '$tag')." ;;
  esac
  version="${tag#v}"
  case "$version" in
    *[!0-9.]*) fail "unexpected release version '$version'." ;;
  esac
  say "Latest release: VideoTune $version"

  case $(compare_versions "$current" "$version") in
    0) say "You already have the latest version."; return 0 ;;
    1) say "This copy is newer than the latest release. Nothing to do."; return 0 ;;
  esac

  work=$(mktemp -d 2>/dev/null || mktemp -d -t videotune) || fail "could not make a temporary folder."
  trap 'rm -rf "$work"' EXIT
  zip_name="videotune-$version.zip"
  base="https://github.com/$REPO/releases/download/$tag"

  say "Downloading $zip_name..."
  curl -fsSL -o "$work/$zip_name" "$base/$zip_name" || fail "could not download $zip_name."
  curl -fsSL -o "$work/SHA256SUMS" "$base/SHA256SUMS" || fail "could not download SHA256SUMS."

  expected=$(awk -v f="$zip_name" '$2 == f || $2 == "*" f { print $1; exit }' "$work/SHA256SUMS")
  [ -n "$expected" ] || fail "SHA256SUMS has no entry for $zip_name."
  actual=$(sha256_of "$work/$zip_name") || fail "no SHA-256 tool found (shasum or sha256sum)."
  [ "$actual" = "$expected" ] || fail "the download does not match its checksum. Nothing was changed."
  say "Checksum matches."

  mkdir "$work/stage" && unzip -q "$work/$zip_name" -d "$work/stage" || fail "could not unpack $zip_name."
  [ "$(manifest_value "$work/stage/manifest.json" version)" = "$version" ] ||
    fail "the zip does not contain VideoTune $version. Nothing was changed."

  # Each file is copied next to its target and then renamed over it, so a
  # file is never half-written and running scripts keep their old copy.
  say "Installing..."
  (cd "$work/stage" && find . -type f) | while IFS= read -r rel; do
    rel="${rel#./}"
    target="$dir/$rel"
    mkdir -p "$(dirname -- "$target")" || exit 1
    cp -p "$work/stage/$rel" "$target.vt-new" && mv -f "$target.vt-new" "$target" || exit 1
  done || fail "could not write every file. Run the update again to finish."

  say ""
  say "Updated to VideoTune $version."
  say "In Chrome, open VideoTune settings and click Reload under Updates, then reload your video tabs."
}

main "$@"; exit $?
