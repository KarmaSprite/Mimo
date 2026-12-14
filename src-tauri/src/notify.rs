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
fn allow_toast(
    setting: windows::core::Result<windows::UI::Notifications::NotificationSetting>,
) -> windows::core::Result<()> {
    use windows::{
        core::HRESULT,
        Win32::Foundation::{ERROR_NOT_FOUND, E_ACCESSDENIED},
        UI::Notifications::NotificationSetting,
    };

    match setting {
        Ok(NotificationSetting::Enabled) => Ok(()),
        Ok(_) => Err(E_ACCESSDENIED.into()),
        // The first toast on a fresh install can create the missing per-app
        // record. Let the shell decide and still propagate any Show failure.
        Err(error) if error.code() == HRESULT::from_win32(ERROR_NOT_FOUND.0) => Ok(()),
        Err(error) => Err(error),
    }
}

#[cfg(windows)]
fn toast(app_id: &str, count: usize) -> windows::core::Result<()> {
    use windows::{
        core::HSTRING,
        Data::Xml::Dom::XmlDocument,
        Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
        UI::Notifications::{ToastNotification, ToastNotificationManager},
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
    allow_toast(notifier.Setting())?;
    let doc = XmlDocument::new()?;
    doc.LoadXml(&HSTRING::from(format!(
        r#"<toast><visual><binding template="ToastGeneric"><text>mimo</text><text>有 {count} 条提醒，请打开日程查看。</text></binding></visual></toast>"#
    )))?;
    notifier.Show(&ToastNotification::CreateToastNotification(&doc)?)
}

#[cfg(all(test, windows))]
mod tests {
    use super::allow_toast;
    use windows::{
        core::{Error, HRESULT},
        Win32::Foundation::{E_ACCESSDENIED, E_FAIL},
        UI::Notifications::NotificationSetting as Setting,
    };

    #[test]
    fn first_install_allows_missing_notification_record() {
        let missing = Error::from_hresult(HRESULT(0x8007_0490_u32 as i32));
        assert!(allow_toast(Err(missing)).is_ok());
        assert!(allow_toast(Ok(Setting::Enabled)).is_ok());
    }

    #[test]
    fn disabled_unknown_and_failed_settings_keep_inbox_fallback() {
        for setting in [
            Setting::DisabledForApplication,
            Setting::DisabledForUser,
            Setting::DisabledByGroupPolicy,
            Setting::DisabledByManifest,
            Setting(-1),
        ] {
            assert_eq!(allow_toast(Ok(setting)).unwrap_err().code(), E_ACCESSDENIED);
        }
        for hr in [E_ACCESSDENIED, E_FAIL] {
            let error = Error::from_hresult(hr);
            assert_eq!(allow_toast(Err(error)).unwrap_err().code(), hr);
        }
    }
}
