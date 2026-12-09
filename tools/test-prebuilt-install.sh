#!/bin/bash
set -euo pipefail

[[ "$(uname -s)/$(uname -m)" == Darwin/arm64 ]] || { printf '%s\n' 'Run this test on Apple Silicon macOS.' >&2; exit 1; }
repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
test_dir="$(mktemp -d "${TMPDIR:-/tmp}/busymon-prebuilt-test.XXXXXX")"
trap 'trash "$test_dir"' EXIT
trap 'printf "FAIL at line %s\n" "$LINENO" >&2' ERR
mkdir "$test_dir/stubs" "$test_dir/assets"
export TMPDIR="$test_dir"
export PATH="$test_dir/stubs:$PATH"
export BUSYMON_LAUNCH_AGENTS_DIR="$test_dir/LaunchAgents"
export BUSYMON_FIXTURE_DIR="$test_dir"
export BUSYMON_FIXTURE_TEAM="$(printf 'TESTTEAM%02d' 42)"
export BUSYMON_FIXTURE_VERSION=1.2.3
tag="companion-v$BUSYMON_FIXTURE_VERSION"
prefix="$test_dir/install with space"
binary="$prefix/bin/busymon-companion"
plist="$BUSYMON_LAUNCH_AGENTS_DIR/io.github.jsonmartin.busymon-companion.plist"
zip=busymon-companion-v$BUSYMON_FIXTURE_VERSION-macos-arm64.zip

cat > "$test_dir/stubs/curl" <<'STUB'
#!/bin/bash
set -euo pipefail
[[ "$*" == *"--proto =https --proto-redir =https"* ]]
url="${!#}"
[[ "$url" == "https://github.com/jsonMartin/busymon/releases/download/companion-v$BUSYMON_FIXTURE_VERSION/"* ]]
printf '%s\n' "$url" >> "$BUSYMON_FIXTURE_DIR/downloads"
cat "$BUSYMON_FIXTURE_DIR/assets/${url##*/}"
STUB

cat > "$test_dir/stubs/codesign" <<'STUB'
#!/bin/bash
set -euo pipefail
[[ "$#" -eq 6 && "$1/$2/$3/$4" == '--verify/--strict/--check-notarization/-R' ]]
printf '%s\n' "$5" >> "$BUSYMON_FIXTURE_DIR/verifications"
# Compile the requirement with macOS, then model Apple's trust result with inert fixture bytes.
/usr/bin/csreq -r "$5" >/dev/null
cmp -s "$6" "$BUSYMON_FIXTURE_DIR/assets/busymon-companion"
[[ -n "$BUSYMON_FIXTURE_TEAM" &&
   "$5" == =anchor\ apple\ generic* &&
   "$5" == *'certificate 1[field.1.2.840.113635.100.6.2.6] exists'* &&
   "$5" == *'certificate leaf[field.1.2.840.113635.100.6.1.13] exists'* &&
   "$5" == *"certificate leaf[subject.OU] = \"$BUSYMON_FIXTURE_TEAM\" and notarized"* &&
   "$5" == *"identifier \"io.github.jsonmartin.busymon-companion\""* &&
   "$5" == *"info[CFBundleShortVersionString] = \"$BUSYMON_FIXTURE_VERSION\""* ]]
STUB

cat > "$test_dir/stubs/unexpected" <<'STUB'
#!/bin/bash
printf '%s\n' "$0" >> "$BUSYMON_FIXTURE_DIR/unexpected"
exit 99
STUB
chmod +x "$test_dir/stubs/"*
for tool in cargo rustc xcode-select brew launchctl; do
  ln -s unexpected "$test_dir/stubs/$tool"
done

# Mach-O header only. Tests exercise archive handling without signing or executing a binary.
printf '\317\372\355\376\014\000\000\001\000\000\000\000\002\000\000\000\000\000\000\000\000\000\000\000\000\000\000\000\000\000\000\000' \
  > "$test_dir/assets/busymon-companion"
(
  cd "$test_dir/assets"
  /usr/bin/zip -q -X "$zip" busymon-companion
  /usr/bin/shasum -a 256 "$zip" > "$zip.sha256"
)

production=(/bin/bash "$repo/install.sh" --prefix "$prefix")
args=(--ref "refs/tags/$tag")
assert_failure() {
  local expected="$1" output
  shift
  if output="$("$@" 2>&1)"; then
    printf 'Expected failure containing %s\n' "$expected" >&2
    return 1
  fi
  [[ "$output" == *"$expected"* ]] || { printf '%s\n' "$output" >&2; return 1; }
  printf 'PASS: %s\n' "$expected"
}

plan="$("${production[@]}" "${args[@]}" --dry-run)"
printf '%s\n' "$plan"
[[ "$plan" == *"$tag"* && "$plan" == *'verify Apple signing'* && "$plan" == *"$plist"* ]]
assert_failure 'the Apple Team ID pin is missing' "${production[@]}" "${args[@]}"
[[ ! -e "$test_dir/downloads" && ! -e "$prefix" && ! -e "$plist" ]]
printf '%s\n' 'PASS: dry-run and an invalid pin leave downloads and live state untouched.'

# Only the disposable installer copy uses the fixture pin and verifier.
sed -e "s/TEAMID_PLACEHOLDER/$BUSYMON_FIXTURE_TEAM/" -e 's|/usr/bin/codesign|codesign|' \
  "$repo/install.sh" > "$test_dir/install.sh"
staged=(/bin/bash "$test_dir/install.sh" --prefix "$prefix" "${args[@]}")

"${staged[@]}"
cmp -s "$binary" "$test_dir/assets/busymon-companion"
[[ -x "$binary" && -f "$plist" ]]
[[ "$(wc -l < "$test_dir/downloads")" -eq 2 && "$(wc -l < "$test_dir/verifications")" -eq 1 ]]
/usr/bin/plutil -lint "$plist"
printf '%s\n' 'PASS: matching signer, signed version and notarization accepted by the fixture verifier.'

printf '%s\n' 'Previous companion bytes' > "$binary"
expected="$(/usr/bin/shasum -a 256 "$binary" "$plist")"
BUSYMON_FIXTURE_TEAM="$(printf 'TESTTEAM%02d' 43)" \
  assert_failure 'companion signature, signed version or notarization verification failed' "${staged[@]}"
[[ "$(/usr/bin/shasum -a 256 "$binary" "$plist")" == "$expected" ]]
printf '%s\n' 'PASS: wrong-team fixture leaves the installed binary and plist untouched.'

BUSYMON_FIXTURE_TEAM='' \
  assert_failure 'companion signature, signed version or notarization verification failed' "${staged[@]}"
[[ "$(/usr/bin/shasum -a 256 "$binary" "$plist")" == "$expected" ]]
printf '%s\n' 'PASS: unsigned fixture leaves the installed binary and plist untouched.'

"${production[@]}" --uninstall
[[ ! -e "$binary" && ! -e "$plist" && ! -e "$test_dir/unexpected" ]]
printf '%s\n' 'PASS: uninstall and all prebuilt cases use neither the toolchain nor launchctl in the test override.'


# Exercise recovery through the real installer with a launchd boundary fixture.
mkdir -p "$test_dir/service-stubs" "$test_dir/service-home/Library/LaunchAgents"
service_plist="$test_dir/service-home/Library/LaunchAgents/${plist##*/}"
export BUSYMON_FIXTURE_BINARY="$binary"
cat > "$test_dir/service-stubs/launchctl" <<'STUB'
#!/bin/bash
set -euo pipefail
state="$BUSYMON_FIXTURE_DIR/service-state"
case "$1" in
  print)
    case "$(cat "$state")" in
      running) printf '%s\n' 'state = running' 'pid = 42' ;;
      exiting) printf '%s\n' 'state = stopped' ;;
      *) exit 1 ;;
    esac ;;
  bootout) printf '%s\n' unloaded > "$state" ;;
  bootstrap)
    if cmp -s "$BUSYMON_FIXTURE_BINARY" "$BUSYMON_FIXTURE_DIR/previous-binary"; then
      printf '%s\n' running > "$state"
    elif [[ "$BUSYMON_FIXTURE_SERVICE" == exiting ]]; then
      printf '%s\n' exiting > "$state"
    else
      exit 1
    fi ;;
  *) exit 99 ;;
esac
STUB
chmod +x "$test_dir/service-stubs/launchctl"
ln -s /usr/bin/true "$test_dir/service-stubs/sleep"
mkdir -p "${binary%/*}"
printf '%s\n' 'previous binary' > "$test_dir/previous-binary"
cp "$test_dir/previous-binary" "$binary"
printf '%s\n' 'previous LaunchAgent contents' > "$service_plist"
expected="$(/usr/bin/shasum -a 256 "$binary" "$service_plist")"
for state in bootstrap-failure exiting; do
  printf '%s\n' running > "$test_dir/service-state"
  (
    unset BUSYMON_LAUNCH_AGENTS_DIR
    export HOME="$test_dir/service-home" PATH="$test_dir/service-stubs:$PATH"
    export BUSYMON_FIXTURE_SERVICE="$state"
    assert_failure 'did not' "${staged[@]}"
  )
  [[ "$(/usr/bin/shasum -a 256 "$binary" "$service_plist")" == "$expected" ]]
  [[ "$(cat "$test_dir/service-state")" == running ]]
  printf 'PASS: %s restores both prior files and the loaded job.\n' "$state"
done
