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
  from_source=no
  while [[ "$#" -gt 0 ]]; do
    case "$1" in
      --prefix|--ref)
        [[ "$#" -ge 2 && -n "$2" && "$2" != --* ]] || fail "$1 requires a value."
        if [[ "$1" == --prefix ]]; then prefix="$2"; else ref="$2"; fi
        shift
        ;;
      --dry-run) dry_run=yes ;;
      --from-source) from_source=yes ;;
      --no-autostart) autostart=no ;;
      --uninstall) uninstall=yes ;;
      --help)
        printf '%s\n' 'Usage: install.sh [--prefix DIR] [--dry-run] [--no-autostart] [--uninstall] [--from-source] [--ref REF]'
        printf '%s\n' "The default prefix is \$HOME/.local. Use --ref with a standalone script to pin a tag or Git commit."
        printf '%s\n' 'Use --ref companion-vX.Y.Z to select a prebuilt release, or --from-source in a checkout.'
        exit 0
        ;;
      *) fail "Unknown option: $1. See --help." ;;
    esac
    shift
  done

  [[ "$prefix" == /* ]] || fail '--prefix must be an absolute path.'
  [[ "$prefix" != *[[:cntrl:]]* ]] || fail '--prefix cannot contain control characters.'
  # Normalize the prefix before resolving existing directories.
  while [[ "$prefix" == *//* ]]; do prefix="${prefix%%//*}/${prefix#*//}"; done
  prefix="${prefix%/}"
  [[ -n "$prefix" ]] || fail '--prefix cannot be /.'
  [[ "$EUID" -ne 0 ]] || fail 'BusyMon is a per-user install. Run it without sudo.'

  name=busymon-companion
  # Piped from curl, the script has no path, so it builds from the public repository.
  script_path="${BASH_SOURCE[0]:-}"
  script_dir=''
  if [[ -f "$script_path" ]]; then script_dir="$(cd -- "$(dirname -- "$script_path")" && pwd -P)"; fi
  if [[ -d "$prefix" ]]; then prefix="$(cd -- "$prefix" && pwd -P)"; fi
  [[ "$prefix" != / ]] || fail '--prefix cannot resolve to /.'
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

  acquire_lifecycle_lock() {
    local user_dir requested_lock
    user_dir="$(/usr/bin/getconf DARWIN_USER_DIR)" || fail 'Could not locate the macOS user directory for the BusyMon install lock.'
    requested_lock="${user_dir%/}/$label.$EUID.lock"
    if ! mkdir -- "$requested_lock"; then
      if [[ -d "$requested_lock" ]]; then
        printf '%s\n' 'If no BusyMon install or uninstall is running, remove the empty lock with:' >&2
        show rmdir -- "$requested_lock" >&2
      fi
      fail 'Could not acquire the BusyMon install lock.'
    fi
    lock="$requested_lock"
  }

  lock_lifecycle() {
    [[ "$dry_run" == no ]] || return 0
    acquire_lifecycle_lock
    trap 'rmdir -- "$lock"' EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
  }

  remove_startup() {
    [[ -f "$startup" ]] || return 0
    current="$(/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:0' "$startup" 2>/dev/null || true)"
    if [[ "$current" == /* && -d "${current%/*}" ]]; then
      current="$(cd -- "${current%/*}" && pwd -P)/${current##*/}"
    fi
    local selected="$binary"
    if [[ -d "$bin_dir" ]]; then selected="$(cd -- "$bin_dir" && pwd -P)/$name"; fi
    if [[ "$current" != "$selected" ]]; then
      printf 'Leaving %s: it starts %s, not %s.\n' "$startup" "$current" "$binary"
      return 0
    fi
    printf 'Removing LaunchAgent %s at %s\n' "$label" "$startup"
    if [[ ! "${BUSYMON_LAUNCH_AGENTS_DIR+x}" ]]; then bootout; fi
    discard "$startup"
  }

  if [[ "$uninstall" == yes ]]; then
    lock_lifecycle
    remove_startup
    if [[ -f "$binary" ]]; then discard "$binary"; fi
    printf '%s\n' 'Uninstall leaves Rust in place.'
    exit 0
  fi

  build_from_source() {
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

    if [[ "$dry_run" == no ]]; then
      xcode-select -p >/dev/null 2>&1 || fail 'Install Apple command line developer tools with xcode-select --install, then rerun this script.'
      if ! command -v cargo >/dev/null; then
        command -v brew >/dev/null || fail 'Install Rust from https://rustup.rs/, then rerun this script.'
        printf '%s\n' 'Cargo is missing. Running brew install rust.'
        run brew install rust </dev/null
      fi
      rust_version="$(rustc --version)" || fail 'Install Rust 1.88 or newer from https://rustup.rs/.'
      if [[ "$rust_version" =~ ^rustc\ 1\.([0-9]+) ]] && [[ "${BASH_REMATCH[1]}" -lt 88 ]]; then
        fail "BusyMon requires Rust 1.88 or newer. Found $rust_version. Update Rust using https://rustup.rs/."
      fi
    else
      show rustc --version
      printf 'Cargo will install %s and update its install records under %s.\n' "$binary" "$prefix"
    fi
    run "${compile[@]}"
  }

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

  activate_startup() {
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
          bootstrap_startup || fail "macOS did not load the LaunchAgent at $startup. Check System Settings > General > Login Items & Extensions, then rerun the installer from your desktop session."
        fi
        startup_status=on
      fi
    fi
  }

  bootstrap_startup() {
    # bootout can return before launchd has released the label.
    local attempt
    for attempt in 1 2 3 4 5; do
      if launchctl bootstrap "$domain" "$startup"; then return 0; fi
      if [[ "$attempt" -lt 5 ]]; then sleep 1; fi
    done
    return 1
  }

  wait_for_service() {
    local expected="$1" job pid executable first_pid='' observations=0 attempt
    for attempt in 1 2 3 4 5; do
      job="$(launchctl print "$domain/$label" 2>/dev/null || true)"
      pid="$(printf '%s\n' "$job" | awk '$1=="state" && $3=="running" {running=1} $1=="pid" && $3~/^[0-9]+$/ {pid=$3} END {if (running && pid) print pid}')"
      if [[ -n "$pid" ]]; then
        [[ -z "$first_pid" || "$pid" == "$first_pid" ]] || return 1
        executable="$(/bin/ps -ww -p "$pid" -o comm= 2>/dev/null)" || return 1
        [[ "$executable" == /* && "$executable" -ef "$expected" ]] || return 1
        first_pid="$pid"
        observations=$((observations + 1))
        # Three observations catch jobs that stop just after the first one-second retry.
        if [[ "$observations" -eq 3 ]]; then return 0; fi
      elif [[ -n "$first_pid" ]]; then
        return 1
      fi
      if [[ "$attempt" -lt 5 ]]; then sleep 1 || return 1; fi
    done
    return 1
  }

  verify_release() {
    local build_tag="$1" archive manifest hash requirement architecture
    local max_binary_bytes=16777216
    archive="$download_dir/$name-v$release_version-macos-arm64.zip"
    manifest="$archive.sha256"
    download_asset() {
      local path="$1" max_bytes="$2"
      curl -q --fail --location --silent --show-error --proto '=https' --proto-redir '=https' \
        --max-filesize "$max_bytes" "$release_url/${path##*/}" | /usr/bin/head -c "$((max_bytes + 1))" > "$path" &&
        [[ "$(wc -c < "$path")" -le "$max_bytes" ]]
    }
    if ! download_asset "$archive" 17825792 || ! download_asset "$manifest" 256; then
      fail "$build_tag: release download failed or exceeded its size limit."
    fi
    hash="$(/usr/bin/shasum -a 256 < "$archive")"
    printf '%s  %s\n' "${hash%% *}" "${archive##*/}" | /usr/bin/cmp -s - "$manifest" ||
      fail "$build_tag: release checksum mismatch."
    if ! /usr/bin/unzip -Z -1 "$archive" | /usr/bin/cmp -s - <(printf '%s\n' "$name") ||
       ! /usr/bin/unzip -Z -l "$archive" | awk -v name="$name" '$1 ~ /^-/ && $NF == name {regular++} END {exit regular != 1}'; then
      fail "$build_tag: expected one regular $name ZIP entry."
    fi
    candidate="$download_dir/$name"
    /usr/bin/unzip -p "$archive" "$name" | /usr/bin/head -c "$((max_binary_bytes + 1))" > "$candidate" &&
      [[ "$(wc -c < "$candidate")" -le "$max_binary_bytes" ]] ||
      fail "$build_tag: could not extract the companion within its size limit."
    architecture="$(/usr/bin/file -b "$candidate")"
    [[ "$architecture" == "Mach-O 64-bit executable arm64" || "$architecture" == "Mach-O 64-bit executable arm64, "* ]] ||
      fail "$build_tag: expected a thin arm64 Mach-O executable."
    requirement="anchor apple generic and identifier \"$label\""
    requirement+=" and certificate 1[field.1.2.840.113635.100.6.2.6] exists"
    requirement+=" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
    requirement+=" and certificate leaf[subject.OU] = \"$team_id\" and notarized"
    requirement+=" and info[CFBundleShortVersionString] = \"$release_version\""
    /usr/bin/codesign --verify --strict --check-notarization -R "=$requirement" "$candidate" ||
      fail "$build_tag: companion signature, signed version or notarization verification failed."
  }

  cleanup_prebuilt() {
    local status="$1" failed=no path
    if [[ "$status" -ne 0 && "$changed" == yes ]]; then
      if [[ ! "${BUSYMON_LAUNCH_AGENTS_DIR+x}" ]]; then bootout || failed=yes; fi
      if [[ -n "$previous_binary" ]]; then
        mv -f -- "$previous_binary" "$binary" || failed=yes
      elif [[ -f "$binary" ]]; then
        unlink "$binary" || failed=yes
      fi
      if [[ -n "$previous_plist" ]]; then
        mv -f -- "$previous_plist" "$startup" || failed=yes
      elif [[ -f "$startup" ]]; then
        unlink "$startup" || failed=yes
      fi
      if [[ "$was_loaded" == yes ]]; then
        if ! bootstrap_startup || ! wait_for_service "$previous_program"; then failed=yes; fi
      fi
      if [[ "$failed" == yes ]]; then
        printf 'Could not restore all BusyMon state. Recovery copies, if present: %s %s\n' "$previous_binary" "$previous_plist" >&2
      fi
    fi
    if [[ "$failed" == no ]]; then
      for path in "$previous_binary" "$previous_plist"; do
        if [[ -n "$path" && -e "$path" ]]; then unlink "$path" || failed=yes; fi
      done
    fi
    for path in "$staged" "$download_dir"/*; do
      if [[ -n "$path" && -e "$path" ]]; then unlink "$path" || failed=yes; fi
    done
    rmdir -- "$download_dir" || failed=yes
    if [[ -n "$lock" ]] && ! rmdir -- "$lock"; then
      printf 'Could not remove the BusyMon install lock: %s\n' "$lock" >&2
      printf '%s\n' 'If no BusyMon install or uninstall is running, inspect and empty the lock directory, then remove it with:' >&2
      show rmdir -- "$lock" >&2
      failed=yes
    fi
    [[ "$failed" == no ]]
  }

  install_prebuilt() {
    release_version="${tag#companion-v}"
    release_url="https://github.com/jsonMartin/busymon/releases/download/$tag"
    # The trust anchor belongs to the reviewed installer, outside the downloaded bytes.
    local -r team_id='TE53RS772T'
    [[ "$team_id" =~ ^[A-Z0-9]{10}$ ]] || fail "$tag: the Apple Team ID pin is missing."
    if [[ "$dry_run" == yes ]]; then
      printf 'Selected prebuilt companion release: %s\n' "$tag"
      printf '%s\n' 'Would download the exact ZIP and checksum, verify Apple signing, signed version and notarization, then replace the companion.'
      activate_startup
      return
    fi
    local major
    major="$(/usr/bin/sw_vers -productVersion)"
    major="${major%%.*}"
    [[ "$major" =~ ^[0-9]+$ && "$major" -ge 15 ]] || fail "$tag: prebuilt installation requires macOS 15 or newer."
    staged='' previous_binary='' previous_plist='' previous_program='' changed=no was_loaded=no lock=''
    download_dir="$(mktemp -d "${TMPDIR:-/tmp}/busymon-prebuilt.XXXXXX")"
    trap 'status=$?; if ! cleanup_prebuilt "$status" && [[ "$status" -eq 0 ]]; then status=1; fi; exit "$status"' EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    verify_release "$tag"
    acquire_lifecycle_lock
    [[ ! -d "$binary" && ! -d "$startup" ]] || fail "$tag: expected file paths for the companion and LaunchAgent."
    [[ ! -L "$binary" && ! -L "$startup" ]] || fail "$tag: companion and LaunchAgent paths must not be symlinks."
    if [[ -f "$binary" ]]; then
      previous_binary="$(mktemp "$binary.previous.XXXXXX")"
      cp -p -- "$binary" "$previous_binary"
    fi
    if [[ -f "$startup" ]]; then
      previous_plist="$(mktemp "$startup.previous.XXXXXX")"
      cp -p -- "$startup" "$previous_plist"
    fi
    if [[ ! "${BUSYMON_LAUNCH_AGENTS_DIR+x}" ]] && launchctl print "$domain/$label" >/dev/null 2>&1; then
      [[ -f "$startup" ]] || fail "$tag: the loaded LaunchAgent has no plist to restore."
      previous_program="$(/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:0' "$startup" 2>/dev/null)" ||
        fail "$tag: the loaded LaunchAgent has no executable path to restore."
      was_loaded=yes
    fi
    mkdir -p -- "$bin_dir"
    staged="$(mktemp "$binary.install.XXXXXX")"
    /usr/bin/install -m 755 "$candidate" "$staged"
    changed=yes
    mv -f -- "$staged" "$binary"
    activate_startup
    if [[ "$autostart" == yes && ! "${BUSYMON_LAUNCH_AGENTS_DIR+x}" ]]; then
      wait_for_service "$binary" || fail "$tag: the LaunchAgent did not keep the installed companion running."
    fi
  }

  tag="${ref#refs/tags/}"
  if [[ "$from_source" == yes ]]; then
    [[ -n "$script_dir" && -f "$script_dir/companion/Cargo.toml" ]] ||
      fail '--from-source requires a checkout of the companion source.'
  fi
  if [[ "$from_source" == no && "$tag" == companion-v* ]]; then
    [[ "$tag" =~ ^companion-v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] ||
      fail 'Expected an exact companion-vX.Y.Z release tag.'
    install_prebuilt
  else
    lock_lifecycle
    build_from_source
    activate_startup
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
