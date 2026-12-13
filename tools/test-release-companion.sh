#!/bin/bash
set -euo pipefail

# Rehearses tools/release-companion.sh with an ad-hoc signature, which needs no Apple account,
# in a disposable clone of the current commit.
[[ "$(uname -s)/$(uname -m)" == Darwin/arm64 ]] || { printf '%s\n' 'Run this test on Apple Silicon macOS.' >&2; exit 1; }
repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
script="$repo/tools/release-companion.sh"
test_dir="$(cd -- "$(mktemp -d "${TMPDIR:-/tmp}/busymon-release-test.XXXXXX")" && pwd -P)"
trap 'trash "$test_dir"' EXIT
trap 'printf "FAIL at line %s\n" "$LINENO" >&2' ERR
# Reuse compiled dependencies. The companion itself still builds from the clone's sources.
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$repo/companion/target}"
unset BUSYMON_TEAM_ID BUSYMON_NOTARY_PROFILE

clone="$test_dir/clone"
git clone --quiet --shared --no-checkout "$repo" "$clone"
git -C "$clone" checkout --quiet --detach "$(git -C "$repo" rev-parse HEAD)"
git -C "$clone" for-each-ref --format='delete %(refname)' refs/tags | git -C "$clone" update-ref --stdin
head_sha="$(git -C "$clone" rev-parse HEAD)"
version="$(sed -n 's/^version = "\(.*\)"$/\1/p' "$clone/companion/Cargo.toml" | head -1)"
tag="companion-v$version"
out="$clone/companion/target/companion-release/$tag"
zip="busymon-companion-v$version-macos-arm64.zip"

release() { (cd "$clone" && "$script" "$@"); }
assert_failure() {
  local expected="$1" output status=0
  shift
  output="$("$@" 2>&1)" || status=$?
  if [[ "$status" -ne 1 || "$output" != *"$expected"* ]]; then
    printf 'Expected exit 1 containing %s; got exit %s:\n%s\n' "$expected" "$status" "$output" >&2
    return 1
  fi
  printf 'PASS: exit %s: %s\n' "$status" "$expected"
}

assert_failure 'Set BUSYMON_SIGNING_IDENTITY' env -u BUSYMON_SIGNING_IDENTITY bash -c 'cd "$1" && "$2" "$3" "$4"' _ "$clone" "$script" "$tag" "$head_sha"
export BUSYMON_SIGNING_IDENTITY=-
assert_failure 'Expected an exact companion-vX.Y.Z tag' release "v$version" "$head_sha"
assert_failure 'Expected an exact companion-vX.Y.Z tag' release "$tag-beta" "$head_sha"
assert_failure 'Expected the full 40-character' release "$tag" "${head_sha:0:7}"
assert_failure "Tag $tag does not exist" release "$tag" "$head_sha"
git -C "$clone" tag "$tag"
assert_failure "$tag points at $head_sha, not" release "$tag" "$(printf '%040d' 0)"
git -C "$clone" -c user.name=test -c user.email=test@example.invalid -c commit.gpgSign=false \
  commit --quiet --allow-empty -m 'Later commit'
assert_failure "Check out $tag first" release "$tag" "$head_sha"
git -C "$clone" checkout --quiet --detach "$tag"
: > "$clone/untracked"
assert_failure 'changed or untracked files' release "$tag" "$head_sha"
unlink "$clone/untracked"
printf '\n' >> "$clone/README.md"
git -C "$clone" config status.renames bad
assert_failure 'git status failed' release "$tag" "$head_sha"
git -C "$clone" config --unset status.renames
git -C "$clone" checkout --quiet -- README.md
BUSYMON_SIGNING_IDENTITY='Developer ID Application' BUSYMON_TEAM_ID=WRONGTEAM1 \
  assert_failure "BUSYMON_TEAM_ID must equal the installer's pin" release "$tag" "$head_sha"
pin="$(sed -n "s/^[[:blank:]]*local -r team_id='\([A-Z0-9]\{10\}\)'\$/\1/p" "$clone/install.sh")"
BUSYMON_SIGNING_IDENTITY='Developer ID Application' BUSYMON_TEAM_ID="$pin" \
  assert_failure 'Set BUSYMON_NOTARY_PROFILE' release "$tag" "$head_sha"
[[ ! -e "$out" ]]
printf '%s\n' 'PASS: tag, commit, checkout, identity and Team ID inputs are checked before building.'

git -C "$clone" tag companion-v0.0.1
assert_failure "reports 'busymon-companion $version', not 0.0.1" release companion-v0.0.1 "$head_sha"
printf '%s\n' 'PASS: a tag that disagrees with the built version produces no assets.'

release "$tag" "$head_sha" > "$test_dir/release.out"
(cd "$out" && /usr/bin/shasum -a 256 -c "$zip.sha256")
[[ "$(cat "$out/$zip.sha256")" =~ ^[0-9a-f]{64}\ \ "$zip"$ ]]
[[ "$(/usr/bin/unzip -Z -1 "$out/$zip")" == busymon-companion ]]
/usr/bin/unzip -p "$out/$zip" busymon-companion > "$test_dir/busymon-companion"
chmod +x "$test_dir/busymon-companion"
[[ "$("$test_dir/busymon-companion" --version)" == "busymon-companion $version" ]]
/usr/bin/codesign --verify --strict \
  -R "=identifier \"io.github.jsonmartin.busymon-companion\" and info[CFBundleShortVersionString] = \"$version\"" \
  "$test_dir/busymon-companion"
grep -F 'flags=0x10002(adhoc,runtime)' "$out/release-record.txt"
grep -F "Commit: $head_sha" "$out/release-record.txt"
grep -F 'Never publish these assets.' "$out/release-record.txt"
printf '%s\n' 'PASS: the ad-hoc rehearsal produces one signed, versioned, Hardened Runtime executable in a ZIP with a matching sidecar.'

assert_failure "$out already exists" release "$tag" "$head_sha"
printf '%s\n' 'PASS: a second run leaves the first assets alone.'
