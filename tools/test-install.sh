#!/bin/bash
set -euo pipefail

[[ "$(uname -s)/$(uname -m)" == Darwin/arm64 ]] || { printf '%s\n' 'Run this test on Apple Silicon macOS.' >&2; exit 1; }
repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
skip_build="${BUSYMON_TEST_SKIP_BUILD:-0}"
if [[ "$skip_build" != 1 ]]; then
  # A temporary prefix isolates BusyMon, but the installer can bootstrap prerequisites outside it.
  if ! developer_dir="$(xcode-select -p 2>/dev/null)" || [[ -z "$developer_dir" ]] ||
    { [[ "$developer_dir" == /Library/Developer/CommandLineTools ]] && ! PATH="$PATH:/usr/sbin" pkgutil --pkg-info=com.apple.pkg.CLTools_Executables >/dev/null 2>&1; } ||
    ! sdk="$(xcrun --sdk macosx --show-sdk-path 2>/dev/null)" || [[ ! -d "$sdk" ]] ||
    ! xcrun --sdk macosx clang --version >/dev/null 2>&1; then
    printf '%s\n' 'The installer self-check needs working Apple developer tools. Install them before running it.' >&2
    exit 1
  fi
  # A rustup shim can fetch a missing toolchain even when it is only asked for --version.
  export RUSTUP_AUTO_INSTALL=0
  if ! cargo --version >/dev/null 2>&1 || ! rustc --version >/dev/null 2>&1; then
    printf '%s\n' 'The installer self-check needs working cargo and rustc on PATH. Set up Rust before running it.' >&2
    exit 1
  fi
fi
test_dir="$(mktemp -d "${TMPDIR:-/tmp}/busymon-install.XXXXXX")"
trap 'trash "$test_dir"' EXIT
trap 'printf "FAIL at line %s\n" "$LINENO" >&2' ERR

export BUSYMON_LAUNCH_AGENTS_DIR="$test_dir/LaunchAgents"
export CARGO_TARGET_DIR="$test_dir/target"
export BUSYMON_TEST_LAUNCHCTL_MARKER="$test_dir/launchctl-invoked"
mkdir "$test_dir/stubs"
cat > "$test_dir/stubs/launchctl" <<'EOF'
#!/bin/bash
: > "$BUSYMON_TEST_LAUNCHCTL_MARKER"
printf '%s\n' 'The installer test must never call launchctl.' >&2
exit 99
EOF
chmod +x "$test_dir/stubs/launchctl"
export PATH="$test_dir/stubs:$PATH"

apple_tools=''
if [[ "$skip_build" == 1 ]]; then
  printf '%s\n' 'Stub mode: Cargo install and uninstall are simulated; no companion build is tested.'
  export BUSYMON_TEST_COMPANION="$repo/companion"
  apple_tools="$test_dir/apple-tools"
  export BUSYMON_TEST_APPLE_TOOLS="$apple_tools"
  mkdir -p "$apple_tools/MacOSX.sdk"
  cat > "$apple_tools/xcode-select" <<'EOF'
#!/bin/bash
state="${BUSYMON_TEST_TOOLS:-xcode}"
case "$*" in
  -p)
    if [[ "$state" == xcode* ]]; then
      printf '%s\n' /Applications/Xcode.app/Contents/Developer
    else
      [[ "$state" != missing || -f "$BUSYMON_TEST_APPLE_TOOLS/prompt" ]] || exit 1
      printf '%s\n' /Library/Developer/CommandLineTools
    fi
    ;;
  --install)
    [[ "$state" == missing ]] || exit 99
    : > "$BUSYMON_TEST_APPLE_TOOLS/prompt"
    ;;
  *) exit 99 ;;
esac
EOF
  cat > "$apple_tools/pkgutil" <<'EOF'
#!/bin/bash
[[ "$*" == --pkg-info=com.apple.pkg.CLTools_Executables ]] || exit 99
case "${BUSYMON_TEST_TOOLS:-xcode}" in
  clt|clt-no-sdk|clt-no-clang) exit 0 ;;
  missing) [[ -f "$BUSYMON_TEST_APPLE_TOOLS/ready" ]] ;;
  *) exit 1 ;;
esac
EOF
  cat > "$apple_tools/xcrun" <<'EOF'
#!/bin/bash
state="${BUSYMON_TEST_TOOLS:-xcode}"
case "$*" in
  '--sdk macosx --show-sdk-path')
    sdk=MacOSX.sdk
    if [[ "$state" == *-no-sdk ]]; then sdk=missing.sdk; fi
    printf '%s/%s\n' "$BUSYMON_TEST_APPLE_TOOLS" "$sdk"
    ;;
  '--sdk macosx clang --version') [[ "$state" != *-no-clang ]] ;;
  *) exit 99 ;;
esac
EOF
  cat > "$apple_tools/sleep" <<'EOF'
#!/bin/bash
[[ "$*" == 5 && -f "$BUSYMON_TEST_APPLE_TOOLS/prompt" && ! -e "$BUSYMON_TEST_APPLE_TOOLS/ready" ]] || exit 99
: > "$BUSYMON_TEST_APPLE_TOOLS/ready"
EOF
  cat > "$test_dir/stubs/rustc" <<'EOF'
#!/bin/bash
[[ "$*" == --version ]] || exit 99
printf '%s\n' 'rustc 1.88.0'
EOF
  cat > "$test_dir/stubs/cargo" <<'EOF'
#!/bin/bash
set -euo pipefail
case "$1" in
  install)
    [[ "$#" == 6 && "$2" == --path && "$3" == "$BUSYMON_TEST_COMPANION" && "$4" == --locked && "$5" == --root ]]
    mkdir -p -- "$6/bin"
    printf '%s\n' '#!/bin/bash' 'exit 99' > "$6/bin/busymon-companion"
    chmod +x "$6/bin/busymon-companion"
    ;;
  uninstall)
    [[ "$#" == 4 && "$2" == --root && "$4" == busymon-companion ]]
    trash "$3/bin/busymon-companion"
    ;;
  *) exit 99 ;;
esac
EOF
  chmod +x "$test_dir/stubs/"{cargo,rustc} "$apple_tools/"{xcode-select,pkgutil,xcrun,sleep}
  export PATH="$apple_tools:$PATH"
fi

prefix="$test_dir/install & test"
installer=(/bin/bash "$repo/install.sh" --prefix "$prefix")
binary="$prefix/bin/busymon-companion"
records="$prefix/.crates.toml"
label=io.github.jsonmartin.busymon-companion
plist="$BUSYMON_LAUNCH_AGENTS_DIR/$label.plist"

before="$(find "$test_dir" -print)"
plan="$("${installer[@]}" --dry-run)"
[[ "$plan" == *'cargo  install  --path'* && "$plan" == *"$plist"* ]]
[[ "$(find "$test_dir" -print)" == "$before" ]]
printf '%s\n' 'PASS: dry-run displays the build and plist without writing files.'

"${installer[@]}"
[[ -x "$binary" ]]
if [[ "$skip_build" != 1 ]]; then
  grep -q '^"busymon-companion ' "$records"
fi
printf '%s\n' 'PASS: the installed companion is executable.'
plutil -lint "$plist"
[[ "$(plutil -extract Label raw -o - "$plist")" == "$label" ]]
[[ "$(plutil -extract ProgramArguments.0 raw -o - "$plist")" == "$binary" ]]
[[ "$(stat -f '%Lp' "$plist")" == 644 ]]
printf '%s\n' 'PASS: the LaunchAgent has the requested label, executable path and mode 644.'

"${installer[@]}"
[[ -x "$binary" && -f "$plist" ]]
printf '%s\n' 'PASS: the second install succeeds.'

"${installer[@]}" --uninstall --dry-run
[[ -x "$binary" && -f "$plist" ]]
"${installer[@]}" --uninstall
[[ ! -e "$binary" && ! -e "$plist" ]]
if [[ -f "$records" ]] && grep -q '^"busymon-companion ' "$records"; then
  printf '%s\n' 'Cargo still records the uninstalled companion.' >&2
  exit 1
fi
"${installer[@]}" --uninstall
printf '%s\n' 'PASS: both uninstalls succeed and dry-run uninstall leaves the files in place.'

expect_error() {
  expected="$1"
  shift
  if output="$(/bin/bash "$repo/install.sh" "$@" 2>&1)"; then
    printf 'Expected failure for %s\n' "$*" >&2
    return 1
  fi
  [[ "$output" == *"$expected"* ]]
  printf 'PASS: %s\n' "$output"
}

expect_error 'Unknown option: --unknown.' --unknown
expect_error 'Unknown option: --from-source.' --from-source
expect_error '--prefix must be an absolute path.' --prefix relative

if [[ "$skip_build" == 1 ]]; then
  before="$(find "$test_dir" -print)"
  for state in xcode-no-clang xcode-no-sdk clt-no-receipt clt-no-sdk clt-no-clang; do
    BUSYMON_TEST_TOOLS="$state" expect_error 'reinstall Command Line Tools for Xcode' --prefix "$test_dir/broken-tools" --no-autostart
  done
  plan="$(BUSYMON_TEST_TOOLS=clt "${installer[@]}" --dry-run)"
  [[ "$plan" == *'cargo  install  --path'* && "$plan" != *'xcode-select  --install'* ]]
  plan="$(BUSYMON_TEST_TOOLS=missing "${installer[@]}" --dry-run)"
  [[ "$plan" == *'xcode-select  --install'*'cargo  install  --path'* ]]
  [[ "$(find "$test_dir" -print)" == "$before" ]]
  printf '%s\n' 'PASS: broken preselections stop promptly, ready CLT plans a build, and missing tools dry-run writes nothing.'

  BUSYMON_TEST_TOOLS=missing "${installer[@]}" --no-autostart
  [[ -f "$apple_tools/prompt" && -f "$apple_tools/ready" && -x "$binary" ]]
  printf '%s\n' 'PASS: the requested Apple installer waits for the selected tools before building.'
fi

plan="$(/bin/bash -s -- --dry-run --prefix "$test_dir/piped" < "$repo/install.sh")"
[[ "$plan" == *'cargo  install  --git'* && "$plan" == *'curl -fsSL'*'--uninstall'* ]]
printf '%s\n' 'PASS: piped from stdin, the dry-run builds from the public repository.'

before="$(find "$test_dir" -print)"
truncated_status=0
truncated="$(sed '$s/.$//' "$repo/install.sh" |
  /bin/bash -s -- --dry-run --prefix "$test_dir/truncated" 2>&1)" || truncated_status=$?
[[ "$truncated_status" -eq 2 && "$truncated" == *'unexpected end of file'* && "$truncated" != *'cargo  install'* ]]
[[ "$(find "$test_dir" -print)" == "$before" ]]
printf '%s\n' 'PASS: truncated input exits before planning or writing an installation.'

before="$(find "$test_dir" -print)"
for ref in v1.0.1 companion-v1.2.3 refs/tags/companion-v1.2.3; do
  plan="$(/bin/bash -s -- --dry-run --prefix "$test_dir/piped" --ref "$ref" < "$repo/install.sh")"
  [[ "$plan" == *'cargo  install  --git'*"--tag  ${ref#refs/tags/}  busymon-companion"* ]]
done
sha=59378a043d3a86ff8029e9f5cc7014981b092ebd
plan="$(/bin/bash -s -- --dry-run --prefix "$test_dir/piped" --ref "$sha" < "$repo/install.sh")"
[[ "$plan" == *'cargo  install  --git'*"--rev  $sha  busymon-companion"* ]]
expect_error 'A checkout always builds its local source.' --dry-run --ref companion-v1.2.3
[[ "$(find "$test_dir" -print)" == "$before" ]]
printf '%s\n' 'PASS: standalone tags and SHAs select Cargo Git installs. Checkouts reject --ref.'

plan="$(HOME="$test_dir/empty-home" CARGO_HOME="$test_dir/empty-cargo" PATH="${apple_tools:+$apple_tools:}/usr/bin:/bin" /bin/bash "$repo/install.sh" --dry-run --prefix "$test_dir/no-rust")"
[[ "$plan" == *'rustup/archive/1.29.0/aarch64-apple-darwin/rustup-init'*'Expected SHA-256:'*'--no-modify-path'* ]]
printf '%s\n' 'PASS: without Cargo or Homebrew, the dry-run plans the pinned rustup install.'

[[ ! -e "$BUSYMON_TEST_LAUNCHCTL_MARKER" ]]
printf '%s\n' 'PASS: launchctl was never invoked.'
