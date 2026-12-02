//! Publish downloaded files across volumes, including redirected destinations.
use std::{fs, io, path::{Path, PathBuf}, sync::atomic::{AtomicU64, Ordering}};

static NEXT: AtomicU64 = AtomicU64::new(0);

fn resolved(path: &Path, depth: usize) -> io::Result<PathBuf> {
    if depth > 40 { return Err(io::Error::other("Too many destination symlinks")); }
    match fs::canonicalize(path) {
        Ok(path) => Ok(path),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            if let Ok(link) = fs::read_link(path) {
                return resolved(&if link.is_absolute() { link } else { path.parent().unwrap_or(Path::new(".")).join(link) }, depth + 1);
            }
            let parent = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
            Ok(fs::canonicalize(parent)?.join(path.file_name().ok_or_else(|| io::Error::other("Missing file name"))?))
        }
        Err(error) => Err(error),
    }
}

pub fn replace(source: &Path, destination: &Path) -> io::Result<()> {
    replace_with(source, destination, |a, b| fs::rename(a, b))
}

fn replace_with(source: &Path, destination: &Path, rename: impl FnOnce(&Path, &Path) -> io::Result<()>) -> io::Result<()> {
    let destination = resolved(destination, 0)?;
    match rename(source, &destination) {
        Ok(()) => return Ok(()),
        Err(error) if error.kind() == io::ErrorKind::CrossesDevices => (),
        Err(error) => return Err(error),
    }
    // create_new prevents concurrent downloads from sharing a staging file.
    let (temporary, mut output) = loop {
        let path = destination.parent().unwrap().join(format!(".swipelate-{}-{}.tmp", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => break (path, file),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    };
    let result = (|| {
        io::copy(&mut fs::File::open(source)?, &mut output)?;
        output.sync_all()?;
        drop(output);
        // Same resolved directory: atomic replacement, never delete the old file first.
        fs::rename(&temporary, &destination)?;
        fs::remove_file(source)
    })();
    // Also handles copy/sync/rename failures; source remains until publication succeeds.
    let _ = fs::remove_file(&temporary);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Dir(PathBuf);
    impl Dir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("swipelate-move-test-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
            fs::create_dir(&path).unwrap(); Self(path)
        }
    }
    impl Drop for Dir { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
    fn cross(_: &Path, _: &Path) -> io::Result<()> { Err(io::Error::from(io::ErrorKind::CrossesDevices)) }
    #[test]
    fn rename_and_cross_device_replace_existing() {
        for fallback in [false, true] {
            let dir = Dir::new(); let src = dir.0.join("src"); let dst = dir.0.join("dst");
            fs::write(&src, b"new").unwrap(); fs::write(&dst, b"old").unwrap();
            if fallback { replace_with(&src, &dst, cross).unwrap(); } else { replace(&src, &dst).unwrap(); }
            assert_eq!(fs::read(dst).unwrap(), b"new"); assert!(!src.exists());
            assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1);
        }
    }
    #[test]
    fn failure_keeps_source_and_cleans_staging() {
        let dir = Dir::new(); let src = dir.0.join("src"); let dst = dir.0.join("dst");
        fs::write(&src, b"new").unwrap(); fs::create_dir(&dst).unwrap();
        assert!(replace_with(&src, &dst, cross).is_err());
        assert_eq!(fs::read(src).unwrap(), b"new");
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 2);
    }
    #[test]
    fn does_not_fallback_on_permission_error() {
        let dir = Dir::new(); let dst = dir.0.join("dst");
        assert_eq!(replace_with(&dir.0.join("missing"), &dst, |_, _| Err(io::ErrorKind::PermissionDenied.into())).unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 0);
    }
    #[cfg(windows)]
    #[test]
    fn windows_error_17_uses_copy_fallback() {
        let dir = Dir::new(); let src = dir.0.join("src"); let dst = dir.0.join("dst");
        fs::write(&src, b"pack").unwrap();
        replace_with(&src, &dst, |_, _| Err(io::Error::from_raw_os_error(17))).unwrap();
        assert_eq!(fs::read(dst).unwrap(), b"pack");
        assert!(!src.exists());
    }
    #[cfg(unix)]
    #[test]
    fn destination_file_symlink_stays_a_symlink() {
        let dir = Dir::new(); let target = Dir::new(); let src = dir.0.join("src"); let link = dir.0.join("link");
        let dst = target.0.join("dst");
        fs::write(&src, b"pack").unwrap();
        // Also exercise a dangling link whose target does not exist yet.
        std::os::unix::fs::symlink(&dst, &link).unwrap();
        replace_with(&src, &link, cross).unwrap();
        assert!(fs::symlink_metadata(link).unwrap().file_type().is_symlink());
        assert_eq!(fs::read(dst).unwrap(), b"pack");
    }
    #[test]
    fn redirected_directory() {
        let dir = Dir::new(); let target = Dir::new(); let link = dir.0.join("redirect");
        #[cfg(windows)]
        assert!(std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(&link).arg(&target.0).output().unwrap().status.success());
        #[cfg(unix)]
        std::os::unix::fs::symlink(&target.0, &link).unwrap();
        let src = dir.0.join("src"); fs::write(&src, b"redirected").unwrap();
        replace_with(&src, &link.join("dst"), cross).unwrap();
        assert_eq!(fs::read(target.0.join("dst")).unwrap(), b"redirected");
        #[cfg(windows)]
        fs::remove_dir(link).unwrap();
    }
}
