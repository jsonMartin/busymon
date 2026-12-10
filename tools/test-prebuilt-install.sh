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
BUSYMON_FIXTURE_TEAM="$(printf 'TESTTEAM%02d' 42)"
export BUSYMON_FIXTURE_TEAM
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

mkdir "$test_dir/user-dir" "$test_dir/other-tmp"
cat > "$test_dir/stubs/getconf" <<'STUB'
#!/bin/bash
[[ "$1" == DARWIN_USER_DIR ]] || exit 99
printf '%s/user-dir/\n' "$BUSYMON_FIXTURE_DIR"
STUB
chmod +x "$test_dir/stubs/getconf"

fixture_installer() {
  # Swap the fixed entry point and isolate the OS trust and service boundaries.
  sed -E -e "s|^([[:blank:]]*local -r team_id=).*|\\1'$1'|" \
    -e 's|^  install_from_source$|  prebuilt_lifecycle|' \
    -e 's|/usr/bin/codesign|codesign|' -e 's|/usr/bin/getconf|getconf|' -e 's|/bin/ps|ps|' \
    "$repo/install.sh" > "$2"
}

fixture_installer '' "$test_dir/missing-pin.sh"
fixture_installer "$BUSYMON_FIXTURE_TEAM" "$test_dir/install.sh"
missing=(/bin/bash "$test_dir/missing-pin.sh" --prefix "$prefix")
fixture=(/bin/bash "$test_dir/install.sh" --prefix "$prefix")
args=(--ref "refs/tags/$tag")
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

staged=("${fixture[@]}" "${args[@]}")
assert_failure 'the Apple Team ID pin is missing' "${missing[@]}" "${args[@]}" --dry-run
assert_failure 'the Apple Team ID pin is missing' "${missing[@]}" "${args[@]}"
plan="$("${staged[@]}" --dry-run)"
[[ "$plan" == *"$tag"* && "$plan" == *'verify Apple signing'* && "$plan" == *"$plist"* ]]
[[ ! -e "$test_dir/downloads" && ! -e "$prefix" && ! -e "$plist" ]]
printf '%s\n' 'PASS: valid-pin dry-run and missing-pin rejection make no live changes.'

lock="$test_dir/user-dir/io.github.jsonmartin.busymon-companion.$EUID.lock"
mkdir "$lock"
TMPDIR="$test_dir/other-tmp" assert_failure 'If no BusyMon install or uninstall is running' "${fixture[@]}" --uninstall
TMPDIR="$test_dir/other-tmp" assert_failure 'If no BusyMon install or uninstall is running' "${staged[@]}"
[[ -d "$lock" && ! -e "$prefix" && ! -e "$plist" ]]
rmdir -- "$lock"
printf '%s\n' 'PASS: the same held lock blocks installs and uninstalls across TMPDIR values.'

mkdir "$test_dir/signal-stubs"
cat > "$test_dir/signal-stubs/mkdir" <<'STUB'
#!/bin/bash
status=0
/bin/mkdir "$@" || status=$?
kill -s "$BUSYMON_FIXTURE_SIGNAL" "$PPID"
exit "$status"
STUB
chmod +x "$test_dir/signal-stubs/mkdir"

assert_lock_cancellation() {
  local signal="$1" expected_status="$2" status=0
  PATH="$test_dir/signal-stubs:$PATH" BUSYMON_FIXTURE_SIGNAL="$signal" \
    "${fixture[@]}" --uninstall > "$test_dir/signal.out" 2> "$test_dir/signal.err" || status=$?
  if [[ "$status" -ne "$expected_status" ]]; then
    printf 'Expected %s to exit %s; got %s.\n' "$signal" "$expected_status" "$status" >&2
    cat "$test_dir/signal.err" >&2
    return 1
  fi
}

for signal in INT TERM; do
  expected_status=130
  if [[ "$signal" == TERM ]]; then expected_status=143; fi
  assert_lock_cancellation "$signal" "$expected_status"
  [[ ! -e "$lock" ]]

  mkdir "$lock"
  assert_lock_cancellation "$signal" "$expected_status"
  [[ -d "$lock" ]]
  rmdir -- "$lock"
  printf 'PASS: %s cleans up an acquired lock and preserves a held lock.\n' "$signal"
done

"${staged[@]}"
cmp -s "$binary" "$test_dir/assets/busymon-companion"
[[ -x "$binary" && -f "$plist" ]]
[[ "$(wc -l < "$test_dir/verifications")" -eq 2 ]]
/usr/bin/plutil -lint "$plist"
printf '%s\n' 'PASS: matching signer, signed version and notarization accepted by the fixture verifier.'

# Exercise a real rmdir failure after both successful and failed activation.
mkdir "$test_dir/cleanup-stubs"
cat > "$test_dir/cleanup-stubs/rmdir" <<'STUB'
#!/bin/bash
if [[ "${2:-}" == "$BUSYMON_FIXTURE_DIR/user-dir/"*.lock ]]; then
  : > "$2/fixture-entry"
fi
exec /bin/rmdir "$@"
STUB
cat > "$test_dir/cleanup-stubs/mv" <<'STUB'
#!/bin/bash
if [[ "$BUSYMON_FIXTURE_ACTIVATION_EXIT" -ne 0 && "${3:-}" == */bin/busymon-companion.install.* ]]; then
  exit "$BUSYMON_FIXTURE_ACTIVATION_EXIT"
fi
exec /bin/mv "$@"
STUB
chmod +x "$test_dir/cleanup-stubs/"*

for activation_exit in 0 42; do
  status=0
  PATH="$test_dir/cleanup-stubs:$PATH" BUSYMON_FIXTURE_ACTIVATION_EXIT="$activation_exit" \
    "${staged[@]}" > "$test_dir/cleanup.out" 2> "$test_dir/cleanup.err" || status=$?
  expected_status="$activation_exit"
  if [[ "$expected_status" -eq 0 ]]; then expected_status=1; fi
  if [[ "$status" -ne "$expected_status" ]]; then
    printf 'Expected lock cleanup case to exit %s; got %s.\n' "$expected_status" "$status" >&2
    cat "$test_dir/cleanup.err" >&2
    exit 1
  fi
  grep -F "Could not remove the BusyMon install lock: $lock" "$test_dir/cleanup.err"
  grep -F 'empty the lock directory' "$test_dir/cleanup.err"
  grep -F "  rmdir  --  $lock" "$test_dir/cleanup.err"
  [[ -f "$lock/fixture-entry" ]]
  unlink "$lock/fixture-entry"
  rmdir -- "$lock"
  printf 'PASS: lock cleanup failure after activation exit %s returns %s.\n' "$activation_exit" "$status"
done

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

"${fixture[@]}" --uninstall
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
start_restarting() {
  printf '0\n' > "$state.polls"
  printf '%s\n' restarting > "$state"
}
case "$1" in
  print)
    case "$(cat "$state")" in
      running|wrong-executable) printf '%s\n' 'state = running' 'pid = 42' ;;
      short-lived)
        polls="$(cat "$state.polls")"
        printf '%s\n' "$((polls + 1))" > "$state.polls"
        if [[ "$polls" -lt 2 ]]; then
          printf '%s\n' 'state = running' 'pid = 42'
        else
          printf '%s\n' 'state = stopped'
        fi ;;
      restarting)
        pids=(40 41 42 42 42)
        polls="$(cat "$state.polls")"
        printf '%s\n' "$((polls + 1))" > "$state.polls"
        printf '%s\n' 'state = running' "pid = ${pids[polls]:-42}" ;;
      exiting) printf '%s\n' 'state = stopped' ;;
      *) exit 1 ;;
    esac ;;
  bootout) printf '%s\n' unloaded > "$state" ;;
  bootstrap)
    if cmp -s "$BUSYMON_FIXTURE_BINARY" "$BUSYMON_FIXTURE_DIR/previous-binary"; then
      case "$BUSYMON_FIXTURE_SERVICE" in
        failed-restore) printf '%s\n' exiting > "$state" ;;
        restarting-restore) start_restarting ;;
        cancelled)
          kill -s TERM "$PPID"
          printf '%s\n' running > "$state" ;;
        *) printf '%s\n' running > "$state" ;;
      esac
    else
      case "$BUSYMON_FIXTURE_SERVICE" in
        exiting|wrong-executable) printf '%s\n' "$BUSYMON_FIXTURE_SERVICE" > "$state" ;;
        cancelled) kill -s INT "$PPID" ;;
        restarting) start_restarting ;;
        short-lived)
          printf '0\n' > "$state.polls"
          printf '%s\n' short-lived > "$state" ;;
        *) exit 1 ;;
      esac
    fi ;;
  *) exit 99 ;;
esac
STUB
cat > "$test_dir/service-stubs/ps" <<'STUB'
#!/bin/bash
case "$*" in
  '-ww -p 40 -o comm='|'-ww -p 41 -o comm='|'-ww -p 42 -o comm=') ;;
  *) exit 99 ;;
esac
if [[ "$(cat "$BUSYMON_FIXTURE_DIR/service-state")" == wrong-executable ]]; then
  printf '%s/previous-binary\n' "$BUSYMON_FIXTURE_DIR"
else
  printf '%s\n' "$BUSYMON_FIXTURE_BINARY"
fi
STUB
chmod +x "$test_dir/service-stubs/launchctl" "$test_dir/service-stubs/ps"
ln -s /usr/bin/true "$test_dir/service-stubs/sleep"
mkdir -p "${binary%/*}"
printf '%s\n' 'previous binary' > "$test_dir/previous-binary"
cp "$test_dir/previous-binary" "$binary"
/usr/bin/plutil -create xml1 "$service_plist"
/usr/libexec/PlistBuddy -c 'Add :ProgramArguments array' -c "Add :ProgramArguments:0 string '$binary'" "$service_plist"
expected="$(/usr/bin/shasum -a 256 "$binary" "$service_plist")"
for state in bootstrap-failure exiting wrong-executable short-lived restarting failed-restore restarting-restore cancelled; do
  printf '%s\n' running > "$test_dir/service-state"
  (
    unset BUSYMON_LAUNCH_AGENTS_DIR
    export HOME="$test_dir/service-home" PATH="$test_dir/service-stubs:$PATH"
    export BUSYMON_FIXTURE_SERVICE="$state"
    if [[ "$state" == *-restore ]]; then
      assert_failure 'Could not restore all BusyMon state' "${staged[@]}"
    elif [[ "$state" == cancelled ]]; then
      status=0
      "${staged[@]}" > "$test_dir/cancelled.out" 2> "$test_dir/cancelled.err" || status=$?
      if [[ "$status" -ne 130 ]]; then
        printf 'Expected cancelled activation to exit 130; got %s.\n' "$status" >&2
        exit 1
      fi
    else
      assert_failure 'did not' "${staged[@]}"
    fi
  )
  [[ "$(/usr/bin/shasum -a 256 "$binary" "$service_plist")" == "$expected" ]]
  [[ ! -e "$lock" ]]
  if [[ "$state" == *-restore ]]; then
    if [[ "$state" == failed-restore ]]; then
      [[ "$(cat "$test_dir/service-state")" == exiting ]]
    else
      [[ "$(cat "$test_dir/service-state")" == restarting ]]
      [[ "$(cat "$test_dir/service-state.polls")" == 2 ]]
    fi
    printf 'PASS: %s is reported as a failed rollback.\n' "$state"
  else
    [[ "$(cat "$test_dir/service-state")" == running ]]
    printf 'PASS: %s restores both prior files and the running job.\n' "$state"
  fi
done
