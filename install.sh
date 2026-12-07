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
      printf 'Leaving %s: it starts %s, not %s.\n' "$startup" "$current" "$binary"
      return 0
    fi
    printf 'Removing LaunchAgent %s at %s\n' "$label" "$startup"
    if [[ ! "${BUSYMON_LAUNCH_AGENTS_DIR+x}" ]]; then bootout; fi
    discard "$startup"
  }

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

  xcode-select -p >/dev/null 2>&1 || fail 'Install Apple command line developer tools with xcode-select --install, then rerun this script.'
  if ! command -v cargo >/dev/null; then
    command -v brew >/dev/null || fail 'Install Rust from https://rustup.rs/, then rerun this script.'
    printf '%s\n' 'Cargo is missing. Running brew install rust.'
    run brew install rust </dev/null
  fi

  if [[ "$dry_run" == no ]]; then
    rust_version="$(rustc --version)" || fail 'Install Rust 1.88 or newer from https://rustup.rs/.'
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
