//! Unregistered, development and portable copies use the app's reminder inbox.
//! Never supply even an unmasked title to the shell.
pub(crate) fn deliver(app: &tauri::AppHandle, count: usize) -> bool {
    if count == 0 || !installed() {
        return false;
    }
    #[cfg(windows)]
    {
        toast(&app.config().identifier, count).is_ok()
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        false
    }
}

fn installed() -> bool {
    !cfg!(debug_assertions)
        && std::env::current_exe()
            .ok()
            .and_then(|path| {
                let dir = path.parent()?;
                Some(dir.join("uninstall.exe").is_file() && !dir.join("portable.flag").exists())
            })
            .unwrap_or(false)
}

#[cfg(windows)]
fn toast(app_id: &str, count: usize) -> windows::core::Result<()> {
    use windows::{
        core::{Error, HSTRING},
        Data::Xml::Dom::XmlDocument,
        Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
        UI::Notifications::{NotificationSetting, ToastNotification, ToastNotificationManager},
    };
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { RoUninitialize() }
        }
    }
    // The reminder worker is a dedicated background thread.
    unsafe {
        RoInitialize(RO_INIT_MULTITHREADED)?;
    }
    let _guard = Apartment;
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id))?;
    if notifier.Setting()? != NotificationSetting::Enabled {
        return Err(Error::from(windows::Win32::Foundation::E_ACCESSDENIED));
    }
    let doc = XmlDocument::new()?;
    doc.LoadXml(&HSTRING::from(format!(
        r#"<toast><visual><binding template="ToastGeneric"><text>mimo</text><text>有 {count} 条提醒，请打开日程查看。</text></binding></visual></toast>"#
    )))?;
    notifier.Show(&ToastNotification::CreateToastNotification(&doc)?)
}
