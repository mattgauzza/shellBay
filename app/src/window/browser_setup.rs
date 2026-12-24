//! Turning the Browser tab on and off: the setting, and what Chrome needs to find shellBay's helper and offer its extension.
//! Tests point SHELLBAY_BROWSER_REG at a key of their own, so they never touch Chrome's.
use crate::base::chrome::EXTENSION_ID;
use std::path::Path;
use winreg::{RegKey, enums::HKEY_CURRENT_USER};

const HOST: &str = "com.shellbay.browser";
const STORE_UPDATES: &str = "https://clients2.google.com/service/update2/crx";

fn root() -> String { std::env::var("SHELLBAY_BROWSER_REG").unwrap_or_else(|_| r"Software\Google\Chrome".into()) }

pub fn on(home: &Path) -> bool { crate::keeper::browser_on(home) }

/// Turns it on or off. On: the setting, the helper's manifest and both registry keys. Off: all of them gone.
/// Whether shellBay offers its extension from the Web Store. Off when trying a copy of the extension loaded by hand, which Chrome would uninstall when the offer goes.
fn offers() -> bool { std::env::var_os("SHELLBAY_BROWSER_NO_OFFER").is_none() }

pub fn set(home: &Path, on: bool) -> Result<(), String> {
    let hk = RegKey::predef(HKEY_CURRENT_USER);
    let (host_key, ext_key) = (format!(r"{}\NativeMessagingHosts\{HOST}", root()), format!(r"{}\Extensions\{EXTENSION_ID}", root()));
    let manifest = home.join("browser-host.json");
    if on {
        let me = std::env::current_exe().map_err(|e| e.to_string())?;
        let m = serde_json::json!({ "name": HOST, "description": "shellBay's helper for its Chrome extension", "path": me, "type": "stdio", "allowed_origins": [format!("chrome-extension://{EXTENSION_ID}/")] });
        std::fs::write(&manifest, serde_json::to_string_pretty(&m).unwrap_or_default()).map_err(|e| e.to_string())?;
        let (k, _) = hk.create_subkey(&host_key).map_err(|e| e.to_string())?;
        k.set_value("", &manifest.display().to_string()).map_err(|e| e.to_string())?;
        if offers() {
            let (k, _) = hk.create_subkey(&ext_key).map_err(|e| e.to_string())?;
            k.set_value("update_url", &STORE_UPDATES).map_err(|e| e.to_string())?;
        }
        std::fs::write(home.join("browser-on"), "").map_err(|e| e.to_string())?;
    } else {
        let _ = std::fs::remove_file(home.join("browser-on"));
        let _ = hk.delete_subkey_all(&host_key);
        // taking the offer away uninstalls the extension, even a copy loaded by hand with its ID
        if offers() { let _ = hk.delete_subkey_all(&ext_key); }
        let _ = std::fs::remove_file(&manifest);
    }
    Ok(())
}
