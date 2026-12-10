#!/bin/bash
set -euo pipefail

# Everything runs inside main, called from the braces on the last line, so a
# download cut off anywhere runs nothing, not even main without its options, and
# no child process can read the rest of a piped script.
main() {
  fail() { printf '%s\n' "$*" >&2; exit 1; }

  show() {
    printf '  %q' "$@"
    printf '\n'
  }

  run() {
    if [[ "$dry_run" == yes ]]; then show "$@"; else "$@"; fi
  }

  prefix="$HOME/.local"
  dry_run=no
  autostart=yes
  uninstall=no
  ref=''
  while [[ "$#" -gt 0 ]]; do
    case "$1" in
      --prefix|--ref)
        [[ "$#" -ge 2 && -n "$2" && "$2" != --* ]] || fail "$1 requires a value."
        if [[ "$1" == --prefix ]]; then prefix="$2"; else ref="$2"; fi
        shift
        ;;
      --dry-run) dry_run=yes ;;
      --no-autostart) autostart=no ;;
      --uninstall) uninstall=yes ;;
      --help)
        printf '%s\n' 'Usage: install.sh [--prefix DIR] [--dry-run] [--no-autostart] [--uninstall] [--ref REF]'
        printf '%s\n' "The default prefix is \$HOME/.local. Use --ref with a standalone script to pin a tag or Git commit."
        printf '%s\n' "If Apple's command line developer tools are missing, choose Install in Apple's window. The script waits, then installs Rust if needed. --dry-run shows the plan."
        printf '%s\n' 'Use the same --prefix DIR with --no-autostart to remove the login item for a custom install path.'
        exit 0
        ;;
      *) fail "Unknown option: $1. See --help." ;;
    esac
    shift
  done

  [[ "$prefix" == /* ]] || fail '--prefix must be an absolute path.'
  [[ "$prefix" != *[[:cntrl:]]* ]] || fail '--prefix cannot contain control characters.'
  # One spelling per prefix: uninstall matches the login item by its exact program path.
  while [[ "$prefix" == *//* ]]; do prefix="${prefix%%//*}/${prefix#*//}"; done
  prefix="${prefix%/}"
  [[ -n "$prefix" ]] || fail '--prefix cannot be /.'
  [[ "$EUID" -ne 0 ]] || fail 'BusyMon is a per-user install. Run it without sudo.'

  name=busymon-companion
  # rustup's install location, for shells that do not have it on PATH.
  cargo_home="${CARGO_HOME:-$HOME/.cargo}"
  rustup_home="${RUSTUP_HOME:-$HOME/.rustup}"
  cargo_bin="$cargo_home/bin"
  check_cargo_path() {
    [[ "$cargo_bin" != *:* ]] || fail 'Cannot add the Cargo bin directory to PATH because it contains a colon. Set CARGO_HOME to a path without a colon.'
  }
  # Piped from curl, the script has no path, so it builds from the public repository.
  script_path="${BASH_SOURCE[0]:-}"
  script_dir=''
  if [[ -f "$script_path" ]]; then script_dir="$(cd -- "$(dirname -- "$script_path")" && pwd -P)"; fi
  bin_dir="${prefix%/}/bin"
  binary="$bin_dir/$name"
  system="$(uname -s)"
  [[ "$system" == Darwin ]] || fail "The BusyMon companion supports Apple Silicon Macs. Detected $system."
  [[ "$(uname -m)" == arm64 ]] || fail 'BusyMon requires a native arm64 shell on an Apple Silicon Mac.'
  label="io.github.jsonmartin.$name"
  startup_dir="${BUSYMON_LAUNCH_AGENTS_DIR-$HOME/Library/LaunchAgents}"
  [[ -n "$startup_dir" ]] || fail 'BUSYMON_LAUNCH_AGENTS_DIR cannot be empty.'
  startup="$startup_dir/$label.plist"
  domain="gui/$EUID"

  bootout() {
    if [[ "$dry_run" == yes ]]; then
      printf '%s\n' '  If the LaunchAgent is loaded:'
      show launchctl bootout "$domain/$label"
    elif launchctl print "$domain/$label" >/dev/null 2>&1; then
      run launchctl bootout "$domain/$label"
    fi
  }

  discard() {
    # macOS before 15 has no trash command.
    if command -v trash >/dev/null; then run trash "$1"; else run unlink "$1"; fi
  }

  remove_startup() {
    [[ -f "$startup" ]] || return 0
    current="$(/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:0' "$startup" 2>/dev/null || true)"
    if [[ "$current" != "$binary" ]]; then
      startup_status='unchanged (the existing login item starts another path)'
      printf 'Leaving %s: it starts %s, not %s.\n' "$startup" "$current" "$binary"
      return 0
    fi
    printf 'Removing LaunchAgent %s at %s\n' "$label" "$startup"
    if [[ ! "${BUSYMON_LAUNCH_AGENTS_DIR+x}" ]]; then bootout; fi
    discard "$startup"
  }

  if [[ "$uninstall" == no || -f "$binary" ]] &&
    ! command -v cargo >/dev/null && [[ -x "$cargo_bin/cargo" ]]; then
    check_cargo_path
    PATH="$cargo_bin:$PATH"
  fi

  if [[ "$uninstall" == yes ]]; then
    if [[ -f "$binary" ]]; then
      command -v cargo >/dev/null || fail "Cargo is required to uninstall $binary. Install Rust from https://rustup.rs/."
    fi
    remove_startup
    if [[ -f "$binary" ]]; then run cargo uninstall --root "$prefix" "$name"; fi
    printf '%s\n' 'Uninstall leaves Rust in place.'
    exit 0
  fi

  compile=(cargo install)
  if [[ -n "$script_dir" && -f "$script_dir/companion/Cargo.toml" ]]; then
    [[ -z "$ref" ]] || fail '--ref requires the standalone installer. A checkout always builds its local source.'
    compile+=(--path "$script_dir/companion" --locked --root "$prefix")
  else
    compile+=(--git "${BUSYMON_REPO:-https://github.com/jsonMartin/busymon}" --locked --root "$prefix")
    if [[ "$ref" =~ ^[[:xdigit:]]{7,40}$ ]]; then
      compile+=(--rev "$ref")
    elif [[ -n "$ref" ]]; then
      compile+=(--tag "${ref#refs/tags/}")
    fi
    compile+=("$name")
  fi

  # The standalone tools can be selected and receipted before the SDK is available.
  tools_ready() {
    local sdk
    developer_dir="$(xcode-select -p 2>/dev/null)" || { developer_dir=''; return 1; }
    [[ -n "$developer_dir" ]] || return 1
    if [[ "$developer_dir" == /Library/Developer/CommandLineTools ]]; then
      PATH="$PATH:/usr/sbin" pkgutil --pkg-info=com.apple.pkg.CLTools_Executables >/dev/null 2>&1 || return 1
    fi
    sdk="$(xcrun --sdk macosx --show-sdk-path 2>/dev/null)" || return 1
    [[ -d "$sdk" ]] && xcrun --sdk macosx clang --version >/dev/null 2>&1
  }

  if ! tools_ready; then
    if [[ -n "$developer_dir" ]]; then
      # A selection and its receipt do not establish that an Apple installer is running.
      fail "The selected Apple developer tools at $developer_dir are incomplete or unusable." \
        "If an Apple tools installation is open, let it finish. Otherwise, reinstall Command Line Tools for Xcode from Apple Developer Downloads, or open Xcode to finish setup and select it in Xcode > Settings > Locations > Command Line Tools." \
        "If you set DEVELOPER_DIR, clear or correct it. Then rerun this script."
    elif [[ "$dry_run" == yes ]]; then
      printf '%s\n' "Apple's command line developer tools are missing. The installer would open Apple's installer and wait for it:"
      show xcode-select --install
    else
      printf '%s\n' "Apple's command line developer tools are missing. Opening Apple's installer: choose Install in its window. This script continues when it finishes. If you cancel that window, press Ctrl+C and rerun this script later."
      xcode-select --install >/dev/null 2>&1 || fail 'Install Apple command line developer tools with xcode-select --install, then rerun this script.'
    fi
    if [[ "$dry_run" == no ]]; then
      waited=0
      until tools_ready; do
        [[ "$waited" -lt 1800 ]] || fail 'Apple command line developer tools are still missing after 30 minutes. Install them with xcode-select --install, then rerun this script.'
        if [[ "$waited" -gt 0 && $((waited % 60)) -eq 0 ]]; then printf "Still waiting for Apple's installer, %d min so far.\n" "$((waited / 60))"; fi
        sleep 5
        waited=$((waited + 5))
      done
    fi
  fi

  if ! command -v cargo >/dev/null; then
    if command -v brew >/dev/null; then
      printf '%s\n' 'Cargo is missing. Running brew install rust.'
      run brew install rust </dev/null
    else
      check_cargo_path
      # Pinned by checksum, so the script runs exactly the rustup release it names.
      rustup_url='https://static.rust-lang.org/rustup/archive/1.29.0/aarch64-apple-darwin/rustup-init'
      rustup_sha=aeb4105778ca1bd3c6b0e75768f581c656633cd51368fa61289b6a71696ac7e1
      printf 'Cargo is missing. The installer uses rustup 1.29.0 to install Rust into %s and %s. Your shell profile is left alone.\n' "$rustup_home" "$cargo_home"
      if [[ "$dry_run" == yes ]]; then
        show curl --proto '=https' --tlsv1.2 -fsSL -o '<temporary file>' "$rustup_url"
        show shasum -a 256 '<temporary file>'
        printf '  Expected SHA-256: %s\n' "$rustup_sha"
        show '<temporary file>' -y --profile minimal --no-modify-path
      else
        rustup_dir=''
        finished_pid=''
        cleanup_rustup() {
          [[ -d "$rustup_dir" ]] || return 0
          if [[ -f "$rustup_dir/rustup-init" ]]; then unlink "$rustup_dir/rustup-init"; fi
          rmdir "$rustup_dir"
        }
        cancel_rustup() {
          trap '' INT TERM
          # Read $! here in case the signal arrived just after starting the command.
          if [[ -n "${!:-}" && "$!" != "$finished_pid" ]]; then
            # Bash background jobs ignore SIGINT, so forward SIGTERM for either signal.
            kill -TERM "$!" 2>/dev/null || true
            wait "$!" 2>/dev/null || true
          fi
          exit "$1"
        }
        run_rustup_step() {
          local status=0
          "$@" </dev/null &
          wait "$!" || status=$?
          finished_pid=$!
          return "$status"
        }
        trap cleanup_rustup EXIT
        trap 'cancel_rustup 130' INT
        trap 'cancel_rustup 143' TERM
        rustup_dir="$(mktemp -d "${TMPDIR:-/tmp}/busymon-rustup.XXXXXX")"
        # rustup decides what to do from its file name, so the download must be called rustup-init.
        rustup_init="$rustup_dir/rustup-init"
        run_rustup_step curl --proto '=https' --tlsv1.2 -fsSL -o "$rustup_init" "$rustup_url" || fail 'The rustup download failed. Install Rust from https://rustup.rs/, then rerun this script.'
        [[ "$(shasum -a 256 "$rustup_init" | cut -d' ' -f1)" == "$rustup_sha" ]] || fail 'The rustup download does not match its pinned checksum, so nothing was run. Install Rust from https://rustup.rs/, then rerun this script.'
        chmod 700 "$rustup_init"
        run_rustup_step "$rustup_init" -y --profile minimal --no-modify-path || fail 'rustup could not install Rust. Install it from https://rustup.rs/, then rerun this script.'
        cleanup_rustup
        trap - EXIT INT TERM
        PATH="$cargo_bin:$PATH"
      fi
    fi
  fi

  if [[ "$dry_run" == no ]]; then
    if ! rust_version="$(rustc --version)"; then
      if [[ -x "$cargo_bin/rustup" ]]; then
        fail "rustc --version failed. Run $(printf 'CARGO_HOME=%q RUSTUP_HOME=%q %q' "$cargo_home" "$rustup_home" "$cargo_bin/rustup") default stable, then rerun this script."
      fi
      fail 'rustc --version failed. Install Rust 1.88 or newer from https://rustup.rs/.'
    fi
    if [[ "$rust_version" =~ ^rustc\ 1\.([0-9]+) ]] && [[ "${BASH_REMATCH[1]}" -lt 88 ]]; then
      fail "BusyMon requires Rust 1.88 or newer. Found $rust_version. Update Rust using https://rustup.rs/."
    fi
  else
    show rustc --version
    printf 'Cargo will install %s and update its install records under %s.\n' "$binary" "$prefix"
  fi
  run "${compile[@]}"

  xml() { printf '%s' "$1" | sed 's/\&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g'; }

  write_startup() (
    content="$1"
    [[ ! -d "$startup" ]] || fail "Expected a file at $startup."
    printf 'Writing %s at %s (mode 644).\n' "$label" "$startup"
    run mkdir -p -- "$startup_dir"
    if [[ "$dry_run" == yes ]]; then
      show mktemp "$startup.XXXXXX"
      printf '  Write to the temporary file:\n%s\n' "$content"
      show chmod 644 '<temporary file>'
      show mv -f -- '<temporary file>' "$startup"
    else
      temp_file="$(mktemp "$startup.XXXXXX")"
      trap 'if [[ -f "$temp_file" ]]; then discard "$temp_file"; fi' EXIT
      printf '%s\n' "$content" > "$temp_file"
      chmod 644 "$temp_file"
      mv -f -- "$temp_file" "$startup"
    fi
  )

  startup_status=off
  if [[ "$autostart" == no ]]; then
    remove_startup
  else
    write_startup "$(cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array><string>$(xml "$binary")</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict>
</plist>
EOF
  )"
    if [[ "${BUSYMON_LAUNCH_AGENTS_DIR+x}" ]]; then
      startup_status='plist written without loading (directory override)'
    else
      bootout
      if [[ "$dry_run" == yes ]]; then
        show launchctl bootstrap "$domain" "$startup"
      else
        # bootout can return before launchd releases the label; bootstrap then fails with error 5.
        for attempt in 1 2 3 4 5; do
          launchctl bootstrap "$domain" "$startup" && break
          [[ "$attempt" -lt 5 ]] || fail "The LaunchAgent file was written to $startup, but macOS did not load it. If BusyMon is switched off in System Settings > General > Login Items & Extensions, switch it on, then rerun the installer from your desktop session."
          sleep 1
        done
      fi
      startup_status=on
    fi
  fi

  if [[ "$dry_run" == yes ]]; then printf 'Would install %s\n' "$binary"; else printf 'Installed %s\n' "$binary"; fi
  printf 'Start at login: %s\n' "$startup_status"
  if [[ -n "$script_dir" ]]; then
    printf 'To uninstall: bash %q --uninstall --prefix %q\n' "$script_dir/$(basename -- "$script_path")" "$prefix"
  else
    printf 'To uninstall: curl -fsSL %s | bash -s -- --uninstall --prefix %q\n' 'https://raw.githubusercontent.com/jsonMartin/busymon/main/install.sh' "$prefix"
  fi
  case ":$PATH:" in
    *":$bin_dir:"*) ;;
    *) printf "Add the binary to your PATH with: export PATH=%q:\"\$PATH\"\n" "$bin_dir" ;;
  esac
  printf '%s\n' 'If macOS Application Firewall asks about incoming connections on first run, choose Allow.'
}

{ main "$@"; }
