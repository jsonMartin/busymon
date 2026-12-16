use std::{env, fs, path::Path};

// A bare executable has no bundle, so its Info.plist goes into __TEXT,__info_plist.
// codesign seals that section, and the installer checks the signed
// CFBundleShortVersionString without running the binary.
fn main() {
    let version = env::var("CARGO_PKG_VERSION").unwrap();
    let plist = Path::new(&env::var("OUT_DIR").unwrap()).join("Info.plist");
    fs::write(
        &plist,
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>io.github.jsonmartin.busymon-companion</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>busymon-companion</string>
  <key>CFBundleShortVersionString</key><string>{version}</string>
  <key>CFBundleVersion</key><string>{version}</string>
</dict>
</plist>
"#
        ),
    )
    .unwrap();
    // One argument per -Xlinker, because -Wl splits at commas, which a build path may contain.
    let path = plist.display().to_string();
    for arg in ["-sectcreate", "__TEXT", "__info_plist", path.as_str()] {
        println!("cargo:rustc-link-arg-bins=-Xlinker");
        println!("cargo:rustc-link-arg-bins={arg}");
    }
    println!("cargo:rerun-if-changed=build.rs");
}
