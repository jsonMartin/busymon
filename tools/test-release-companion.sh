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
# A comma and a space in the build path catch linker arguments that split on them.
export CARGO_TARGET_DIR="$test_dir/target, with comma"
unset BUSYMON_TEAM_ID BUSYMON_NOTARY_PROFILE

clone="$test_dir/clone"
git clone --quiet --shared --no-checkout "$repo" "$clone"
git -C "$clone" checkout --quiet --detach "$(git -C "$repo" rev-parse HEAD)"
git -C "$clone" for-each-ref --format='delete %(refname)' refs/tags | git -C "$clone" update-ref --stdin
head_sha="$(git -C "$clone" rev-parse HEAD)"
version="$(sed -n 's/^version = "\(.*\)"$/\1/p' "$clone/companion/Cargo.toml" | head -1)"
tag="companion-v$version"
releases="$clone/companion/target/companion-release"
out="$releases/$tag-adhoc-rehearsal"
zip="busymon-companion-v$version-macos-arm64-adhoc-rehearsal.zip"

release() { (cd "$clone" && "$script" "$@"); }
# macOS /bin/bash 3.2 does not stop on a failed [[ ]] under set -e, so assertions call die.
die() { printf 'FAIL at line %s\n' "$1" >&2; exit 1; }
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
[[ ! -e "$out" ]] || die "$LINENO"
printf '%s\n' 'PASS: tag, commit, checkout, identity and Team ID inputs are checked before building.'

git -C "$clone" tag companion-v0.0.1
assert_failure "reports 'busymon-companion $version', not 0.0.1" release companion-v0.0.1 "$head_sha"
printf '%s\n' 'PASS: a tag that disagrees with the built version produces no assets.'

# A cargo stand-in builds a small versioned executable, so these cases need no Rust build.
mkdir "$test_dir/stub"
cat > "$test_dir/stub/cargo" <<'STUB'
#!/bin/bash
set -euo pipefail
while [[ "$1" != --target-dir ]]; do shift; done
out="$2/aarch64-apple-darwin/release"
mkdir -p "$out"
printf '<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>%s</string></dict></plist>' \
  "$STUB_VERSION" > "$out/Info.plist"
printf '#include <stdio.h>\nconst char note[] = "%s";\nconst unsigned char pad[%s] = {1};\n%s\n' "$STUB_NOTE" "$STUB_PAD" \
  "int main(void) { puts(\"busymon-companion $STUB_VERSION\"); return pad[0] + note[0] - note[0] - 1; }" > "$out/stub.c"
/usr/bin/clang -O0 -mmacosx-version-min=15.0 -o "$out/busymon-companion" "$out/stub.c" \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$out/Info.plist"
STUB
chmod +x "$test_dir/stub/cargo"
stub() { PATH="$test_dir/stub:$PATH" CARGO_TARGET_DIR="$test_dir/stub-target" STUB_VERSION="$version" "$@"; }

STUB_NOTE="$clone/src" STUB_PAD=1 stub assert_failure "The executable contains the build path $clone." release "$tag" "$head_sha"
printf '%s\n' 'PASS: a build path left in the executable stops the release before signing.'
# Signing rewrites the executable, so the limit applies to the signed bytes that ship.
STUB_NOTE=none STUB_PAD=16760000 stub assert_failure 'The signed executable is over the installer limit of 16 MiB.' \
  release "$tag" "$head_sha"
printf '%s\n' 'PASS: the size limit applies to the signed executable.'
# A relative target directory is scanned as its absolute path, so a short name such as "build" that the
# executable happens to contain is no false alarm. Reaching the size check shows the scan passed.
PATH="$test_dir/stub:$PATH" CARGO_TARGET_DIR=companion/target/rel STUB_VERSION="$version" STUB_NOTE=companion/target/rel \
  STUB_PAD=16760000 assert_failure 'The signed executable is over the installer limit of 16 MiB.' release "$tag" "$head_sha"
printf '%s\n' 'PASS: a relative target directory is scanned as its absolute path.'
[[ -z "$(find "$releases" -mindepth 1 -maxdepth 1 ! -name '.staging.*')" ]] || die "$LINENO"
printf '%s\n' 'PASS: failed runs leave nothing in the final location.'

release "$tag" "$head_sha" > "$test_dir/release.out"
[[ ! -e "$releases/$tag" && "$(ls "$out")" != *busymon-companion-v$version-macos-arm64.zip* ]] || die "$LINENO"
(cd "$out" && /usr/bin/shasum -a 256 -c "$zip.sha256")
[[ "$(cat "$out/$zip.sha256")" =~ ^[0-9a-f]{64}\ \ "$zip"$ ]] || die "$LINENO"
[[ "$(/usr/bin/unzip -Z -1 "$out/$zip")" == busymon-companion ]] || die "$LINENO"
/usr/bin/unzip -p "$out/$zip" busymon-companion > "$test_dir/busymon-companion"
chmod +x "$test_dir/busymon-companion"
[[ "$("$test_dir/busymon-companion" --version)" == "busymon-companion $version" ]] || die "$LINENO"
/usr/bin/codesign --verify --strict \
  -R "=identifier \"io.github.jsonmartin.busymon-companion\" and info[CFBundleShortVersionString] = \"$version\"" \
  "$test_dir/busymon-companion"
if /usr/bin/grep -a -q -F -e "$HOME" -e "/Users/$(id -un)" -e "$test_dir" "$test_dir/busymon-companion"; then
  printf '%s\n' 'The packaged executable contains a build path.' >&2
  exit 1
fi
grep -F 'flags=0x10002(adhoc,runtime)' "$out/release-record.txt"
grep -F "Commit: $head_sha" "$out/release-record.txt"
grep -F 'Never publish these assets.' "$out/release-record.txt"
# Compare the production requirement with the installer's, clause by clause, without signing credentials.
clauses() { /usr/bin/csreq -r "=$1" -t | awk '{gsub(/ and /, "\n"); print}' | sort; }
# These variables feed the installer's own requirement lines through eval.
# shellcheck disable=SC2034,SC2154
installer_requirement="$(
  label=io.github.jsonmartin.busymon-companion team_id="$pin" release_version="$version"
  eval "$(grep -E '^[[:blank:]]*requirement\+?=' "$clone/install.sh")"
  printf '%s' "$requirement"
)"
recorded="$(sed -n 's/^Production requirement: //p' "$out/release-record.txt")"
[[ "$installer_requirement" == *'leaf[subject.OU]'* && -n "$recorded" ]] || die "$LINENO"
cmp <(clauses "$installer_requirement") <(clauses "$recorded")
printf '%s\n' "PASS: the recorded production requirement matches the installer's clause by clause."
printf '%s\n' 'PASS: the ad-hoc rehearsal produces one signed, versioned, Hardened Runtime executable in a ZIP with a matching sidecar.'

assert_failure "$out already exists" release "$tag" "$head_sha"
printf '%s\n' 'PASS: a second run leaves the first assets alone.'
