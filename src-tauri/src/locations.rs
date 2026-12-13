//! Choose storage before creating a WebView, opening the database or loading settings.
use std::{
    fs::{self, File, Metadata},
    io::{self, ErrorKind, Write},
    path::{Component, Path, PathBuf},
};
use tauri::Manager;

const EXE_ERROR: &str =
    "无法确认 mimo 所在的文件夹或便携标志。请将程序完整复制到可写的普通文件夹后重试。";
const PORTABLE_ERROR: &str = "便携版无法安全写入 data 或 webview 文件夹。请将整个便携版文件夹复制到有写入权限的位置，保留 portable.flag 和原有数据，并检查可用空间。请勿使用目录联接或符号链接。";
const LOCAL_ERROR: &str =
    "无法安全写入 mimo 的本地应用数据目录。请检查当前用户的写入权限、可用空间和目录联接后重试。";

#[derive(Debug)]
pub(crate) struct Locations {
    pub root: PathBuf,
    pub webview: PathBuf,
    pub portable: bool,
}

pub(crate) fn resolve(app: &tauri::AppHandle) -> Result<Locations, String> {
    let exe = std::env::current_exe().map_err(|_| EXE_ERROR)?;
    resolve_at(&exe, || app.path().app_local_data_dir().ok(), probe)
}

fn resolve_at(
    exe: &Path,
    local: impl FnOnce() -> Option<PathBuf>,
    writable: impl Fn(&Path) -> io::Result<()>,
) -> Result<Locations, String> {
    let folder = exe.parent().ok_or(EXE_ERROR)?;
    check_chain(folder).map_err(|_| EXE_ERROR)?;
    if !plain_file(exe).map_err(|_| EXE_ERROR)? {
        return Err(EXE_ERROR.into());
    }
    // Only a missing marker selects the installed profile. Never parse its contents
    // or ask for the user's installed profile when the marker is present.
    let portable = plain_file(&folder.join("portable.flag")).map_err(|_| EXE_ERROR)?;
    let (base, message) = if portable {
        (folder.to_owned(), PORTABLE_ERROR)
    } else {
        let base = local().ok_or(LOCAL_ERROR)?;
        check_chain(base.parent().ok_or(LOCAL_ERROR)?).map_err(|_| LOCAL_ERROR)?;
        (base, LOCAL_ERROR)
    };
    let root = base.join("data");
    let webview = if portable {
        base.join("webview")
    } else {
        base.clone()
    };
    let _base = open_directory(&base).map_err(|_| message)?;
    let _data = open_directory(&root).map_err(|_| message)?;
    let _web = open_directory(&webview).map_err(|_| message)?;
    writable(&root)
        .and_then(|()| writable(&webview))
        .map_err(|_| message)?;
    Ok(Locations {
        root,
        webview,
        portable,
    })
}

fn is_link(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    metadata.file_type().is_symlink()
}

pub(crate) fn plain_file(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && !is_link(&meta) => Ok(true),
        Ok(_) => Err(ErrorKind::InvalidData.into()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

fn check_directory(metadata: &Metadata) -> io::Result<()> {
    if !metadata.is_dir() || is_link(metadata) {
        return Err(ErrorKind::InvalidData.into());
    }
    Ok(())
}

pub(crate) fn check_chain(path: &Path) -> io::Result<()> {
    if !path.is_absolute() {
        return Err(ErrorKind::InvalidInput.into());
    }
    let mut current = PathBuf::new();
    for part in path.components() {
        if part == Component::ParentDir {
            return Err(ErrorKind::InvalidInput.into());
        }
        current.push(part);
        if matches!(part, Component::Normal(_)) {
            check_directory(&fs::symlink_metadata(&current)?)?;
        }
    }
    Ok(())
}

fn open_directory(path: &Path) -> io::Result<File> {
    if let Err(error) = fs::create_dir(path) {
        if error.kind() != ErrorKind::AlreadyExists {
            return Err(error);
        }
    }
    check_directory(&fs::symlink_metadata(path)?)?;
    let mut options = File::options();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        // Keep the selected directory from being renamed or swapped during the probes.
        options
            .share_mode(1 | 2)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let directory = options.open(path)?;
    check_directory(&directory.metadata()?)?;
    Ok(directory)
}

fn probe(directory: &Path) -> io::Result<()> {
    let test = directory.join(format!(".mimo-{}.tmp", uuid::Uuid::new_v4()));
    let mut file = File::create_new(&test)?;
    let result = file.write_all(&[0]).and_then(|()| file.sync_all());
    drop(file);
    let cleanup = fs::remove_file(test);
    result.and(cleanup)
}

#[cfg(windows)]
pub(crate) fn startup_error(text: &str) {
    use windows::{
        core::{w, HSTRING},
        Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK},
    };
    let message = HSTRING::from(text);
    unsafe {
        let _ = MessageBoxW(None, &message, w!("mimo 无法启动"), MB_OK | MB_ICONERROR);
    }
}

#[cfg(not(windows))]
pub(crate) fn startup_error(text: &str) {
    eprintln!("mimo 无法启动。{text}");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build(folder: &Path) -> PathBuf {
        fs::create_dir(folder).unwrap();
        let exe = folder.join("mimo.exe");
        fs::write(&exe, []).unwrap();
        exe
    }

    fn no_fallback() -> Option<PathBuf> {
        panic!("portable mode must not inspect the installed profile")
    }

    #[test]
    fn marker_only_beside_exe_switches_both_directories_without_touching_existing_data() {
        let paths = tempfile::tempdir().unwrap();
        let dir = paths.path().join("便携 测试");
        let exe = build(&dir);
        let local = paths.path().join("installed");
        fs::write(paths.path().join("portable.flag"), []).unwrap();
        let installed = resolve_at(&exe, || Some(local.clone()), probe).unwrap();
        assert!(!installed.portable);
        assert_eq!(installed.root, local.join("data"));
        assert_eq!(installed.webview, local);
        assert!(!dir.join("data").exists());
        fs::write(installed.root.join("keep"), b"sample").unwrap();
        fs::write(dir.join("portable.flag"), b"ignored").unwrap();
        let portable = resolve_at(&exe, no_fallback, probe).unwrap();
        assert!(portable.portable);
        assert_eq!(portable.root, dir.join("data"));
        assert_eq!(portable.webview, dir.join("webview"));
        for path in [&portable.root, &portable.webview] {
            assert_eq!(fs::read_dir(path).unwrap().count(), 0);
        }
        assert_eq!(fs::read(installed.root.join("keep")).unwrap(), b"sample");
    }

    #[test]
    fn invalid_marker_and_relative_executable_stop_before_any_profile_is_used() {
        let paths = tempfile::tempdir().unwrap();
        let dir = paths.path().join("app");
        let exe = build(&dir);
        fs::create_dir(dir.join("portable.flag")).unwrap();
        assert_eq!(resolve_at(&exe, no_fallback, probe).unwrap_err(), EXE_ERROR);
        assert_eq!(
            resolve_at(Path::new("mimo.exe"), no_fallback, probe).unwrap_err(),
            EXE_ERROR
        );
        assert!(!dir.join("data").exists());
    }

    #[test]
    fn permission_denied_in_either_directory_does_not_switch_to_an_empty_profile() {
        let paths = tempfile::tempdir().unwrap();
        let dir = paths.path().join("app");
        let exe = build(&dir);
        fs::write(dir.join("portable.flag"), []).unwrap();
        for denied in ["data", "webview"] {
            let error = resolve_at(&exe, no_fallback, |path| {
                if path.ends_with(denied) {
                    Err(ErrorKind::PermissionDenied.into())
                } else {
                    probe(path)
                }
            })
            .unwrap_err();
            assert_eq!(error, PORTABLE_ERROR);
        }
        fs::remove_dir(dir.join("webview")).unwrap();
        fs::write(dir.join("webview"), b"keep").unwrap();
        assert_eq!(
            resolve_at(&exe, no_fallback, probe).unwrap_err(),
            PORTABLE_ERROR
        );
        assert_eq!(fs::read(dir.join("webview")).unwrap(), b"keep");
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "requires pwsh and permission to create a test directory junction"]
    fn rejects_windows_junction_before_writing_to_either_directory() {
        let paths = tempfile::tempdir().unwrap();
        let dir = paths.path().join("app");
        let exe = build(&dir);
        let target = paths.path().join("unrelated");
        fs::create_dir(&target).unwrap();
        fs::write(dir.join("portable.flag"), []).unwrap();
        for child in ["webview", "data"] {
            let link = dir.join(child);
            if link.exists() {
                fs::remove_dir(&link).unwrap();
            }
            let result = std::process::Command::new("pwsh")
                .args(["-NoProfile", "-NonInteractive", "-Command",
                    "$ErrorActionPreference = 'Stop'; New-Item -ItemType Junction -Path $env:MIMO_LOCATION_LINK -Target $env:MIMO_LOCATION_TARGET | Out-Null"])
                .env("MIMO_LOCATION_LINK", &link)
                .env("MIMO_LOCATION_TARGET", &target)
                .output().unwrap();
            assert!(result.status.success());
            let error =
                resolve_at(&exe, no_fallback, |_| panic!("probe must not run")).unwrap_err();
            assert_eq!(error, PORTABLE_ERROR);
            assert_eq!(fs::read_dir(&target).unwrap().count(), 0);
            fs::remove_dir(&link).unwrap();
        }
    }
}
