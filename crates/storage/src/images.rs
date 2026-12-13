use std::{
    fs::{self, File, Metadata, OpenOptions},
    io::{self, Cursor, Read, Write},
    path::{Path, PathBuf},
};

use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
use sha2::{Digest, Sha256};
use uuid::Uuid;

const DIRECTORY: &str = "attachments";
const MAX_FILE_SIZE: usize = 8 * 1024 * 1024;
const MAX_SIDE: u32 = 8192;
const MAX_PIXELS: u64 = 16 * 1024 * 1024;
const MAX_DECODE_BYTES: u64 = 128 * 1024 * 1024;
const INVALID_IMAGE: &str = "invalid_image";
const WRITE_FAILED: &str = "write_failed";
const MISSING_IMAGE: &str = "missing_image";

pub(crate) struct StoredImage {
    pub id: String,
    pub relative_path: String,
    pub mime: String,
    pub bytes: i64,
    pub sha256: String,
}

pub(crate) fn store(root: &Path, bytes: &[u8]) -> Result<StoredImage, String> {
    let (extension, mime) = validate_image(bytes)?;
    let directory = AttachmentDirectory::open(root, true).map_err(|_| WRITE_FAILED)?;
    let id = Uuid::new_v4().to_string();
    let filename = format!("{id}.{extension}");
    write_atomic(&directory.path.join(&filename), |file| {
        file.write_all(bytes)
    })?;
    Ok(StoredImage {
        id,
        relative_path: format!("{DIRECTORY}/{filename}"),
        mime: mime.to_owned(),
        bytes: bytes.len() as i64,
        sha256: digest(bytes),
    })
}

pub(crate) fn read(root: &Path, relative_path: &str, sha256: &str) -> Result<Vec<u8>, String> {
    let filename = checked_filename(relative_path).ok_or(MISSING_IMAGE)?;
    let directory = AttachmentDirectory::open(root, false).map_err(|_| MISSING_IMAGE)?;
    let path = directory.path.join(filename);
    let metadata = fs::symlink_metadata(&path).map_err(|_| MISSING_IMAGE)?;
    if !is_regular_file(&metadata) || metadata.len() > MAX_FILE_SIZE as u64 {
        return Err(MISSING_IMAGE.into());
    }
    let file = open_image_file(&path).map_err(|_| MISSING_IMAGE)?;
    let metadata = file.metadata().map_err(|_| MISSING_IMAGE)?;
    if !is_regular_file(&metadata) || metadata.len() > MAX_FILE_SIZE as u64 {
        return Err(MISSING_IMAGE.into());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(MAX_FILE_SIZE as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| MISSING_IMAGE)?;
    if bytes.len() > MAX_FILE_SIZE || digest(&bytes) != sha256 {
        return Err(MISSING_IMAGE.into());
    }
    Ok(bytes)
}

pub(crate) fn remove(root: &Path, relative_path: &str) -> Result<(), String> {
    let filename = checked_filename(relative_path).ok_or(INVALID_IMAGE)?;
    let directory = match AttachmentDirectory::open(root, false) {
        Ok(directory) => directory,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err(WRITE_FAILED.into()),
    };
    let path = directory.path.join(filename);
    match fs::symlink_metadata(&path) {
        Ok(metadata) if is_regular_file(&metadata) => {}
        Ok(_) => return Err(WRITE_FAILED.into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err(WRITE_FAILED.into()),
    }
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(WRITE_FAILED.into()),
    }
}

pub(crate) fn validate_image(bytes: &[u8]) -> Result<(&'static str, &'static str), String> {
    if bytes.is_empty() || bytes.len() > MAX_FILE_SIZE {
        return Err(INVALID_IMAGE.into());
    }
    let format = image::guess_format(bytes).map_err(|_| INVALID_IMAGE)?;
    let info = match format {
        ImageFormat::Png => ("png", "image/png"),
        ImageFormat::Jpeg => ("jpg", "image/jpeg"),
        ImageFormat::WebP => ("webp", "image/webp"),
        ImageFormat::Gif => ("gif", "image/gif"),
        _ => return Err(INVALID_IMAGE.into()),
    };
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    limits.max_alloc = Some(MAX_DECODE_BYTES);
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    reader.limits(limits.clone());
    let mut decoder = reader.into_decoder().map_err(|_| INVALID_IMAGE)?;
    let (width, height) = decoder.dimensions();
    if width == 0
        || height == 0
        || width > MAX_SIDE
        || height > MAX_SIDE
        || u64::from(width) * u64::from(height) > MAX_PIXELS
    {
        return Err(INVALID_IMAGE.into());
    }
    limits
        .reserve(decoder.total_bytes())
        .map_err(|_| INVALID_IMAGE)?;
    decoder.set_limits(limits).map_err(|_| INVALID_IMAGE)?;
    DynamicImage::from_decoder(decoder).map_err(|_| INVALID_IMAGE)?;
    Ok(info)
}

fn checked_filename(relative_path: &str) -> Option<&str> {
    let filename = relative_path.strip_prefix("attachments/")?;
    let (id, extension) = filename.split_once('.')?;
    let uuid = Uuid::parse_str(id).ok()?;
    (uuid.hyphenated().to_string() == id && matches!(extension, "png" | "jpg" | "webp" | "gif"))
        .then_some(filename)
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

struct AttachmentDirectory {
    path: PathBuf,
    #[cfg(windows)]
    _root: File,
    #[cfg(windows)]
    _directory: File,
}

impl AttachmentDirectory {
    fn open(root: &Path, create: bool) -> io::Result<Self> {
        #[cfg(windows)]
        let root_handle = open_directory(root)?;
        #[cfg(not(windows))]
        check_directory(&fs::symlink_metadata(root)?)?;
        let path = fs::canonicalize(root)?.join(DIRECTORY);
        if create {
            match fs::create_dir(&path) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
        #[cfg(windows)]
        let directory_handle = open_directory(&path)?;
        #[cfg(not(windows))]
        check_directory(&fs::symlink_metadata(&path)?)?;
        Ok(Self {
            path,
            #[cfg(windows)]
            _root: root_handle,
            #[cfg(windows)]
            _directory: directory_handle,
        })
    }
}

fn check_directory(metadata: &Metadata) -> io::Result<()> {
    if !metadata.is_dir() || is_link(metadata) {
        return Err(io::Error::from(io::ErrorKind::InvalidData));
    }
    Ok(())
}

fn is_regular_file(metadata: &Metadata) -> bool {
    metadata.is_file() && !is_link(metadata)
}

fn is_link(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

#[cfg(windows)]
const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
#[cfg(windows)]
const FILE_SHARE_READ: u32 = 1;
#[cfg(windows)]
const FILE_SHARE_WRITE: u32 = 2;

#[cfg(windows)]
fn open_directory(path: &Path) -> io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    // Allow child entries to change while holding the directory itself against rename/delete.
    let directory = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    check_directory(&directory.metadata()?)?;
    Ok(directory)
}

fn open_image_file(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    options.open(path)
}

fn write_atomic(
    path: &Path,
    write: impl FnOnce(&mut File) -> io::Result<()>,
) -> Result<(), String> {
    let temporary_path = path.with_file_name(format!(".{}.part", Uuid::new_v4()));
    let mut temporary = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary_path)
        .map_err(|_| WRITE_FAILED)?;
    let result = write(&mut temporary).and_then(|()| temporary.sync_all());
    drop(temporary);
    let result = result.and_then(|()| publish(&temporary_path, path));
    if result.is_err() {
        let _ = fs::remove_file(&temporary_path);
        return Err(WRITE_FAILED.into());
    }
    Ok(())
}

#[cfg(windows)]
fn publish(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
    }
    // Both paths are beneath a canonical directory and use generated names.
    let from: Vec<_> = from.as_os_str().encode_wide().chain([0]).collect();
    let to: Vec<_> = to.as_os_str().encode_wide().chain([0]).collect();
    // With no flags the same-volume move fails if the destination already exists.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(windows))]
fn publish(from: &Path, to: &Path) -> io::Result<()> {
    fs::hard_link(from, to)?;
    if let Err(error) = fs::remove_file(from) {
        let _ = fs::remove_file(to);
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(format: ImageFormat) -> Vec<u8> {
        let mut bytes = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(2, 2)
            .write_to(&mut bytes, format)
            .unwrap();
        bytes.into_inner()
    }

    #[test]
    fn managed_copy_survives_original_removal_and_rejects_damage() {
        let root = tempfile::tempdir().unwrap();
        let original = root.path().join("example.png");
        let bytes = sample(ImageFormat::Png);
        fs::write(&original, &bytes).unwrap();
        let saved = store(root.path(), &fs::read(&original).unwrap()).unwrap();
        fs::remove_file(original).unwrap();
        assert_eq!(saved.relative_path, format!("attachments/{}.png", saved.id));
        assert_eq!(saved.mime, "image/png");
        assert_eq!(saved.bytes, bytes.len() as i64);
        assert_eq!(
            read(root.path(), &saved.relative_path, &saved.sha256).unwrap(),
            bytes
        );
        fs::write(root.path().join(&saved.relative_path), b"damaged").unwrap();
        assert_eq!(
            read(root.path(), &saved.relative_path, &saved.sha256).unwrap_err(),
            MISSING_IMAGE
        );
        remove(root.path(), &saved.relative_path).unwrap();
        remove(root.path(), &saved.relative_path).unwrap();
    }

    #[test]
    fn validates_supported_formats_and_rejects_fake_or_oversized_data() {
        for (format, mime) in [
            (ImageFormat::Png, "image/png"),
            (ImageFormat::Jpeg, "image/jpeg"),
            (ImageFormat::WebP, "image/webp"),
            (ImageFormat::Gif, "image/gif"),
        ] {
            assert_eq!(validate_image(&sample(format)).unwrap().1, mime);
        }
        assert_eq!(
            validate_image(b"\x89PNG\r\n\x1a\n").unwrap_err(),
            INVALID_IMAGE
        );
        assert_eq!(
            validate_image(&vec![0; MAX_FILE_SIZE + 1]).unwrap_err(),
            INVALID_IMAGE
        );
        let mut too_wide = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(MAX_SIDE + 1, 1)
            .write_to(&mut too_wide, ImageFormat::Png)
            .unwrap();
        assert_eq!(
            validate_image(too_wide.get_ref()).unwrap_err(),
            INVALID_IMAGE
        );
    }

    #[test]
    fn failed_write_and_collision_leave_no_partial_image() {
        let root = tempfile::tempdir().unwrap();
        let destination = root.path().join("test.png");
        let result = write_atomic(&destination, |file| {
            file.write_all(b"partial data")?;
            Err(io::Error::from(io::ErrorKind::StorageFull))
        });
        assert_eq!(result.unwrap_err(), WRITE_FAILED);
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);

        fs::write(&destination, b"original").unwrap();
        assert_eq!(
            write_atomic(&destination, |file| file.write_all(b"replacement")).unwrap_err(),
            WRITE_FAILED
        );
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
        assert_eq!(fs::read(&destination).unwrap(), b"original");
    }

    #[test]
    fn invalid_paths_cannot_escape_attachment_directory() {
        let root = tempfile::tempdir().unwrap();
        for path in [
            "attachments/../example.png",
            "attachments\\e0d116e8-4835-4250-b53e-36e45ae62853.png",
            "attachments/e0d116e8-4835-4250-b53e-36e45ae62853.png:other",
            "C:/example.png",
        ] {
            assert_eq!(read(root.path(), path, "").unwrap_err(), MISSING_IMAGE);
            assert_eq!(remove(root.path(), path).unwrap_err(), INVALID_IMAGE);
        }
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "requires Windows permission to create a directory junction"]
    fn rejects_directory_junctions_without_touching_the_target() {
        use std::process::Command;

        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let existing = store(outside.path(), &sample(ImageFormat::Png)).unwrap();
        let link = root.path().join(DIRECTORY);
        let target = outside.path().join(DIRECTORY);
        let result = Command::new("pwsh.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "$ErrorActionPreference = 'Stop'; New-Item -ItemType Junction -Path $env:DESKPLAN_IMAGE_TEST_LINK -Target $env:DESKPLAN_IMAGE_TEST_TARGET | Out-Null",
            ])
            .env("DESKPLAN_IMAGE_TEST_LINK", &link)
            .env("DESKPLAN_IMAGE_TEST_TARGET", &target)
            .output()
            .unwrap();
        assert!(result.status.success(), "unable to create test junction");

        let written = store(root.path(), &sample(ImageFormat::Png));
        let loaded = read(root.path(), &existing.relative_path, &existing.sha256);
        let removed = remove(root.path(), &existing.relative_path);
        fs::remove_dir(link).unwrap();
        assert_eq!(written.err().as_deref(), Some(WRITE_FAILED));
        assert_eq!(loaded.unwrap_err(), MISSING_IMAGE);
        assert_eq!(removed.unwrap_err(), WRITE_FAILED);
        assert_eq!(fs::read_dir(target).unwrap().count(), 1);
        assert!(read(outside.path(), &existing.relative_path, &existing.sha256).is_ok());
    }
}
