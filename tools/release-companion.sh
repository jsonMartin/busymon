#!/bin/bash
set -euo pipefail

# Builds, signs, notarizes and packages the prebuilt companion from an approved
# companion-vX.Y.Z tag, on an Apple Silicon Mac, from the top of a clean checkout of that tag.
#
#   tools/release-companion.sh companion-vX.Y.Z <full commit SHA the tag must point at>
#
# BUSYMON_SIGNING_IDENTITY  Developer ID Application identity in your keychain, or - for an
#                           ad-hoc rehearsal that needs no Apple account and is never publishable.
# BUSYMON_TEAM_ID           Apple Team ID. Must equal the pin in install.sh.
# BUSYMON_NOTARY_PROFILE    Profile saved with xcrun notarytool store-credentials.
#
# The assets land in companion/target/companion-release/<tag>/.

fail() { printf 'release-companion: %s\n' "$*" >&2; exit 1; }

[[ "$#" -eq 2 ]] || fail 'Usage: tools/release-companion.sh companion-vX.Y.Z <full commit SHA>'
tag="$1"
expected_sha="$2"
[[ "$tag" =~ ^companion-v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || fail "Expected an exact companion-vX.Y.Z tag, got $tag."
[[ "$expected_sha" =~ ^[0-9a-f]{40}$ ]] || fail 'Expected the full 40-character lowercase commit SHA.'
[[ "$(uname -s)/$(uname -m)" == Darwin/arm64 ]] || fail 'Run this in a native arm64 shell on an Apple Silicon Mac.'
identity="${BUSYMON_SIGNING_IDENTITY:-}"
[[ -n "$identity" ]] || fail 'Set BUSYMON_SIGNING_IDENTITY, or - for an ad-hoc rehearsal.'

version="${tag#companion-v}"
name=busymon-companion
label="io.github.jsonmartin.$name"
repo="$(git rev-parse --show-toplevel)"
cd "$repo"

sha="$(git rev-parse --verify --quiet "refs/tags/$tag^{commit}")" || fail "Tag $tag does not exist."
[[ "$sha" == "$expected_sha" ]] || fail "$tag points at $sha, not $expected_sha."
[[ "$(git rev-parse HEAD)" == "$sha" ]] || fail "Check out $tag first. HEAD is $(git rev-parse HEAD)."
changes="$(git status --porcelain --untracked-files=all)" || fail 'git status failed, so the checkout cannot be shown to be clean.'
[[ -z "$changes" ]] || fail 'The checkout has changed or untracked files.'

pin="$(sed -n "s/^[[:blank:]]*local -r team_id='\([A-Z0-9]\{10\}\)'\$/\1/p" install.sh)"
[[ "$pin" =~ ^[A-Z0-9]{10}$ ]] || fail 'Could not read the Apple Team ID pin from install.sh.'
# The installer's requirement without "notarized", which is added once Apple accepts the ZIP.
# Rehearsals record it, and the rehearsal test compares it with the installer's.
production="anchor apple generic and identifier \"$label\""
production+=" and certificate 1[field.1.2.840.113635.100.6.2.6] exists"
production+=" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
production+=" and certificate leaf[subject.OU] = \"$pin\""
production+=" and info[CFBundleShortVersionString] = \"$version\""
if [[ "$identity" == - ]]; then
  adhoc=yes
  requirement="identifier \"$label\" and info[CFBundleShortVersionString] = \"$version\""
else
  adhoc=no
  [[ "${BUSYMON_TEAM_ID:-}" == "$pin" ]] || fail "BUSYMON_TEAM_ID must equal the installer's pin, $pin."
  [[ -n "${BUSYMON_NOTARY_PROFILE:-}" ]] || fail 'Set BUSYMON_NOTARY_PROFILE to a profile saved with xcrun notarytool store-credentials.'
  requirement="$production"
fi

# Rehearsal assets get their own names, which the installer never downloads.
asset="$name-v$version-macos-arm64"
out="$repo/companion/target/companion-release/$tag"
if [[ "$adhoc" == yes ]]; then asset+=-adhoc-rehearsal; out+=-adhoc-rehearsal; fi
[[ ! -e "$out" ]] || fail "$out already exists. Move it aside to prepare again."
target_dir="${CARGO_TARGET_DIR:-$repo/companion/target}"
# Cargo resolves a relative target directory from the repository root, where this script runs. Remap and scan the absolute path.
[[ "$target_dir" == /* ]] || target_dir="$repo/$target_dir"
# The published binary must not carry the builder's paths. When several prefixes match, rustc applies the last.
private_paths=("$HOME" "${CARGO_HOME:-$HOME/.cargo}" "${RUSTUP_HOME:-$HOME/.rustup}" "$repo" "$target_dir")
remaps=()
for index in "${!private_paths[@]}"; do remaps+=("--remap-path-prefix=${private_paths[index]}=/build/$index"); done

# The encoded form keeps paths with spaces whole. It replaces any RUSTFLAGS for this build.
CARGO_ENCODED_RUSTFLAGS="$(IFS=$'\x1f'; printf '%s' "${remaps[*]}")" MACOSX_DEPLOYMENT_TARGET=15.0 \
  cargo build --manifest-path companion/Cargo.toml --release --locked --target aarch64-apple-darwin --target-dir "$target_dir"
# Work in a staging folder and move it into place only when every check has passed.
mkdir -p "${out%/*}"
stage="$(mktemp -d "${out%/*}/.staging.XXXXXX")"
mkdir "$stage/build" "$stage/extracted"
candidate="$stage/build/$name"
/usr/bin/install -m 755 "$target_dir/aarch64-apple-darwin/release/$name" "$candidate"

for path in "${private_paths[@]}" "/Users/$(id -un)"; do
  # grep exits 1 for no match and 2 for an error, so only 1 is clean.
  status=0
  /usr/bin/grep -a -q -F -- "$path" "$candidate" || status=$?
  [[ "$status" != 0 ]] || fail "The executable contains the build path $path."
  [[ "$status" == 1 ]] || fail "Could not scan the executable for the build path $path."
done

# Same limits and architecture check as the installer.
architecture="$(/usr/bin/file -b "$candidate")"
[[ "$architecture" == "Mach-O 64-bit executable arm64" || "$architecture" == "Mach-O 64-bit executable arm64, "* ]] ||
  fail "Expected a thin arm64 Mach-O executable, got: $architecture"
reported="$("$candidate" --version)"
[[ "$reported" == "$name $version" ]] || fail "The build reports '$reported', not $version. Check companion/Cargo.toml."
unsigned_sha256="$(/usr/bin/shasum -a 256 < "$candidate")"
unsigned_sha256="${unsigned_sha256%% *}"

check_signature() {
  local file="$1" details runtime='flags=0x[0-9a-f]+\(([a-z-]+,)*runtime[,)]'
  shift
  /usr/bin/codesign --verify --strict "$@" "$file" ||
    fail "$file failed strict signature verification of identifier, signer, Team ID, signed version or notarization."
  details="$(/usr/bin/codesign -dvvv "$file" 2>&1)"
  [[ "$details" =~ $runtime ]] || fail "$file is not signed with Hardened Runtime."
  [[ "$adhoc" == yes || "$details" == *$'\nTimestamp='* ]] || fail "$file has no secure timestamp."
}

sign=(/usr/bin/codesign --force --sign "$identity" --identifier "$label" --options runtime)
if [[ "$adhoc" == yes ]]; then sign+=(--timestamp=none); else sign+=(--timestamp); fi
"${sign[@]}" "$candidate"

zip="$stage/$asset.zip"
/usr/bin/ditto -c -k --norsrc --noextattr --noacl --noqtn "$candidate" "$zip"
[[ "$(wc -c < "$zip")" -le 17825792 ]] || fail 'The ZIP is over the installer limit of 17 MiB.'
/usr/bin/unzip -Z -1 "$zip" | /usr/bin/cmp -s - <(printf '%s\n' "$name") ||
  fail "Expected the ZIP to hold only $name."
/usr/bin/unzip -Z -l "$zip" | awk -v name="$name" '$1 ~ /^-/ && $NF == name {regular++} END {exit regular != 1}' ||
  fail "Expected $name to be a regular file in the ZIP."

# Check the bytes users will get, the way the installer does, before anything goes to Apple.
extracted="$stage/extracted/$name"
/usr/bin/unzip -p "$zip" "$name" > "$extracted"
[[ "$(wc -c < "$extracted")" -le 16777216 ]] || fail 'The signed executable is over the installer limit of 16 MiB.'
check_signature "$extracted" -R "=$requirement"

notary=none
if [[ "$adhoc" == no ]]; then
  xcrun notarytool submit "$zip" --keychain-profile "$BUSYMON_NOTARY_PROFILE" --wait --output-format json \
    > "$stage/notary-submit.json" || true
  submission="$(/usr/bin/plutil -extract id raw -o - "$stage/notary-submit.json" 2>/dev/null)" ||
    fail "Notarization submission failed. See $stage/notary-submit.json."
  status="$(/usr/bin/plutil -extract status raw -o - "$stage/notary-submit.json")"
  xcrun notarytool log "$submission" --keychain-profile "$BUSYMON_NOTARY_PROFILE" "$stage/notary-log.json" ||
    printf 'Could not save the notary log for %s.\n' "$submission" >&2
  [[ "$status" == Accepted ]] || fail "Notarization of $submission finished as $status. See $stage/notary-log.json."
  notary="$submission $status"
  requirement+=' and notarized'
  # Apple's ticket service can trail a just-accepted submission.
  for attempt in 1 2 3 4 5 6; do
    if /usr/bin/codesign --verify --strict --check-notarization -R "=$requirement" "$extracted"; then break; fi
    [[ "$attempt" -lt 6 ]] || fail 'Apple has no positive notarization ticket for the extracted companion.'
    sleep 10
  done
  check_signature "$extracted" --check-notarization -R "=$requirement"
fi

(cd "$stage" && /usr/bin/shasum -a 256 "${zip##*/}" > "${zip##*/}.sha256")
{
  printf 'Tag: %s\nCommit: %s\nUnsigned SHA-256: %s\nNotary submission: %s\n' "$tag" "$sha" "$unsigned_sha256" "$notary"
  printf 'Asset SHA-256: %s\n' "$(cat "$zip.sha256")"
  printf 'Production requirement: %s and notarized\n' "$production"
  printf '\n%s\n' "$(/usr/bin/codesign -dvvv "$extracted" 2>&1)"
  if [[ "$adhoc" == yes ]]; then printf '%s\n' 'Ad-hoc rehearsal: not Developer ID signed or notarized. Never publish these assets.'; fi
} > "$stage/release-record.txt"
[[ ! -e "$out" ]] || fail "$out appeared during the run. The checked assets are in $stage."
mv -- "$stage" "$out"
cat "$out/release-record.txt"
printf 'Release assets: %s and %s.sha256\n' "$out/$asset.zip" "$out/$asset.zip"
