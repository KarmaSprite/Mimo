//! The vault is not a trusted filesystem. Reject junctions and paths outside
//! the two-level managed layout. Never follow a path taken directly from JSON.
use super::{valid_attachment, INVALID, LIMIT, PATH, SPACE, WRITE};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, Metadata, OpenOptions},
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
};

pub(super) fn write_error(error: io::Error) -> String {
    match error.kind() {
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => SPACE,
        io::ErrorKind::AlreadyExists => PATH,
        _ => WRITE,
    }
    .into()
}

fn link(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

pub(super) fn directory(path: &Path, create: bool) -> Result<PathBuf, String> {
    if path.as_os_str().is_empty() || path.components().any(|c| c == Component::ParentDir) {
        return Err(PATH.into());
    }
    let path = std::path::absolute(path).map_err(|_| PATH)?;
    let mut ancestors: Vec<_> = path.ancestors().collect();
    while let Some(parent) = ancestors.pop() {
        match fs::symlink_metadata(parent) {
            Ok(meta) if meta.is_dir() && !link(&meta) => (),
            Err(error) if create && error.kind() == io::ErrorKind::NotFound => {
                fs::create_dir(parent).map_err(write_error)?;
            }
            _ => return Err(PATH.into()),
        }
    }
    fs::canonicalize(path).map_err(|_| PATH.into())
}

#[cfg(windows)]
fn single_link(file: &File) -> bool {
    use std::os::windows::io::AsRawHandle;
    // BY_HANDLE_FILE_INFORMATION is thirteen DWORDs, including three FILETIMEs.
    #[repr(C)]
    struct Info {
        attributes_and_times: [u32; 7],
        volume: u32,
        size: [u32; 2],
        links: u32,
        index: [u32; 2],
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandle(file: *mut std::ffi::c_void, info: *mut Info) -> i32;
    }
    let mut info = Info {
        attributes_and_times: [0; 7],
        volume: 0,
        size: [0; 2],
        links: 0,
        index: [0; 2],
    };
    unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) != 0 && info.links == 1 }
}

pub(super) fn input(path: &Path, max: u64) -> Result<File, String> {
    let meta = fs::symlink_metadata(path).map_err(|_| INVALID)?;
    if !meta.is_file() || link(&meta) {
        return Err(PATH.into());
    }
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        opts.share_mode(1).custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let file = opts.open(path).map_err(|_| INVALID)?;
    let meta = file.metadata().map_err(|_| INVALID)?;
    if !meta.is_file() || link(&meta) {
        return Err(PATH.into());
    }
    #[cfg(windows)]
    if !single_link(&file) {
        return Err(PATH.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.nlink() != 1 {
            return Err(PATH.into());
        }
    }
    if meta.len() > max {
        return Err(LIMIT.into());
    }
    Ok(file)
}

pub(super) fn put(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = File::create_new(path).map_err(write_error)?;
    file.write_all(bytes)
        .and_then(|()| file.sync_all())
        .map_err(write_error)
}

pub(super) fn digest(
    source: &Path,
    target: Option<&Path>,
    max: u64,
) -> Result<(u64, String), String> {
    let mut file = input(source, max)?.take(max + 1);
    let mut output = target
        .map(File::create_new)
        .transpose()
        .map_err(write_error)?;
    let mut hasher = Sha256::new();
    let mut size = 0u64;
    let mut buf = [0u8; 32 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|_| INVALID)?;
        if n == 0 {
            break;
        }
        size += n as u64;
        if size > max {
            return Err(LIMIT.into());
        }
        hasher.update(&buf[..n]);
        if let Some(f) = &mut output {
            f.write_all(&buf[..n]).map_err(write_error)?;
        }
    }
    if let Some(f) = output {
        f.sync_all().map_err(write_error)?;
    }
    Ok((size, format!("{:x}", hasher.finalize())))
}

#[cfg(windows)]
pub(super) fn free_space(path: &Path) -> Result<u64, String> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(
            path: *const u16,
            free: *mut u64,
            total: *mut u64,
            all: *mut u64,
        ) -> i32;
    }
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0;
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        Err(WRITE.into())
    } else {
        Ok(free)
    }
}

#[cfg(not(windows))]
pub(super) fn free_space(_: &Path) -> Result<u64, String> {
    // Other hosts rely on actual write, fsync and SQLite full errors.
    Ok(u64::MAX)
}

/// Owns only a newly created directory. Drop never recursively deletes a user
/// path or a directory that another process has populated with unrelated data.
pub(super) struct Staging(pub PathBuf);

impl Staging {
    pub fn create(path: PathBuf) -> Result<Self, String> {
        fs::create_dir(&path).map_err(write_error)?;
        let stage = Self(path);
        fs::create_dir(stage.0.join("attachments")).map_err(write_error)?;
        Ok(stage)
    }
    pub fn keep(mut self) {
        self.0.clear();
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        if self.0.as_os_str().is_empty() || directory(&self.0, false).is_err() {
            return;
        }
        let images = self.0.join("attachments");
        if directory(&images, false).is_ok() {
            if let Ok(entries) = fs::read_dir(&images) {
                for file in entries.flatten() {
                    let name = format!("attachments/{}", file.file_name().to_string_lossy());
                    if valid_attachment(&name) {
                        let _ = crate::images::remove(&self.0, &name);
                    }
                }
            }
            let _ = fs::remove_dir(images);
        }
        for leaf in [
            super::DATABASE,
            "deskplan.sqlite3-journal",
            "deskplan.sqlite3-wal",
            "deskplan.sqlite3-shm",
            super::MANIFEST,
        ] {
            let _ = fs::remove_file(self.0.join(leaf));
        }
        let _ = fs::remove_dir(&self.0);
    }
}
