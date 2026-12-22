//! The form of paths. The pages know only `/` as separator (`src/app/shims/path.ts`), and Git and
//! the user should not see the prefix `\\?\` that Windows puts in front of a real path.

use std::io;
use std::path::{Path, PathBuf};

/// The real path (links resolved, spelled as on the disk).
pub fn real(path: &Path) -> io::Result<PathBuf> {
    path.canonicalize().map(plain)
}

#[cfg(not(windows))]
fn plain(path: PathBuf) -> PathBuf {
    path
}

/// `\\?\C:\a` → `C:\a`, `\\?\UNC\server\share` → `\\server\share`.
#[cfg(windows)]
fn plain(path: PathBuf) -> PathBuf {
    let Some(rest) = path.to_str().and_then(|text| text.strip_prefix(r"\\?\")) else {
        return path;
    };
    if let Some(share) = rest.strip_prefix(r"UNC\") {
        return format!(r"\\{share}").into();
    }
    // Others, for example a volume without a letter, exist only in the long form.
    match rest.as_bytes() {
        [_, b':', b'\\', ..] => rest.into(),
        _ => path,
    }
}

#[cfg(not(windows))]
pub fn for_page(path: PathBuf) -> PathBuf {
    path
}

#[cfg(windows)]
pub fn for_page(path: PathBuf) -> PathBuf {
    match path.to_str() {
        Some(text) => text.replace('\\', "/").into(),
        None => path,
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn removes_the_prefix_of_real_paths() {
        for (long, short) in [
            (r"\\?\C:\a b\c", r"C:\a b\c"),
            (r"\\?\C:\", r"C:\"),
            (r"\\?\UNC\server\share\a", r"\\server\share\a"),
            (r"\\?\Volume{1}\a", r"\\?\Volume{1}\a"),
            (r"C:\a", r"C:\a"),
        ] {
            assert_eq!(plain(long.into()).to_str(), Some(short));
        }
        assert_eq!(
            for_page(r"\\server\share\a".into()).to_str(),
            Some("//server/share/a")
        );
    }
}
