fn main() {
    println!("cargo:rerun-if-env-changed=SWIPELATE_UPDATER_PUBLIC_KEY");
    // Build scripts run on the host; select by target so Windows is unaffected.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        link_macos_compiler_rt();
        if let Ok(manifest_dir) = std::env::var("CARGO_MANIFEST_DIR") {
            let plist = std::path::Path::new(&manifest_dir).join("Info.plist");
            if plist.exists() {
                println!("cargo:rerun-if-changed={}", plist.display());
                println!("cargo:rustc-link-arg-bins=-Wl,-sectcreate,__TEXT,__info_plist,{}", plist.display());
            }
        }
    }
    tauri_build::build()
}

fn link_macos_compiler_rt() {
    // ort-sys rc.15 no longer links this prerequisite of its bundled CoreML code.
    // It provides __isPlatformVersionAtLeast (Objective-C availability checks).
    // See https://github.com/pykeio/ort/pull/600 for the earlier upstream linkage.
    println!("cargo:rerun-if-env-changed=DEVELOPER_DIR");
    let output = std::process::Command::new("xcrun")
        .args(["clang", "--print-resource-dir"])
        .output()
        .expect("macOS builds require xcrun and the Xcode command line tools");
    assert!(
        output.status.success(),
        "xcrun clang --print-resource-dir failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let resource_dir = std::str::from_utf8(&output.stdout)
        .expect("clang resource directory must be UTF-8")
        .trim();
    assert!(
        !resource_dir.is_empty(),
        "clang resource directory is empty"
    );
    let lib_dir = std::path::Path::new(resource_dir).join("lib/darwin");
    let archive = lib_dir.join("libclang_rt.osx.a");
    assert!(
        archive.is_file(),
        "missing compiler-rt: {}",
        archive.display()
    );
    println!("cargo:rerun-if-changed={}", archive.display());
    println!("cargo:rustc-link-search=native={}", lib_dir.display());
    // Propagate the native library through the rlib to binaries and tests too.
    println!("cargo:rustc-link-lib=static=clang_rt.osx");
}
