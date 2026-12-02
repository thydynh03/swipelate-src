fn main() {
    println!("cargo:rerun-if-env-changed=SWIPELATE_UPDATER_PUBLIC_KEY");
    tauri_build::build()
}
