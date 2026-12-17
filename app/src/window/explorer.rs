//! "Open Project in shellBay" in the menu of a folder in Explorer. The installer adds it, and it stays away once it was turned off.
use crate::base::start::installed;
use std::path::PathBuf;
use winreg::{RegKey, enums::HKEY_CURRENT_USER};

const CLASSES: &str = r"Software\Classes";
/// A folder, the empty space inside one, and a drive.
const PLACES: [&str; 3] = [r"Directory\shell\shellBay", r"Directory\Background\shell\shellBay", r"Drive\shell\shellBay"];
const ONE: &str = "MultiSelectModel";
const OWN: &str = r"Software\shellBay";
const OFF: &str = "NotInExplorer";

fn user() -> RegKey { RegKey::predef(HKEY_CURRENT_USER) }
fn write(classes: &str, exe: &str) -> std::io::Result<()> {
    for p in PLACES {
        let (k, _) = user().create_subkey(format!(r"{classes}\{p}"))?;
        k.set_value("", &"Open Project in shellBay")?;
        k.set_value("Icon", &exe)?;
        // in the empty space of a folder nothing is selected, and asking for one there hides the entry
        if p.contains("Background") { let _ = k.delete_value(ONE); } else { k.set_value(ONE, &"Single")?; }
        user().create_subkey(format!(r"{classes}\{p}\command"))?.0.set_value("", &format!("\"{exe}\" --open \"%V\""))?;
    }
    Ok(())
}
fn erase(classes: &str) { for p in PLACES { let _ = user().delete_subkey_all(format!(r"{classes}\{p}")); } }
fn there(classes: &str) -> bool { user().open_subkey(format!(r"{classes}\{}\command", PLACES[0])).is_ok() }

/// None for a copy that is not installed, which must not put itself there.
pub fn on() -> Option<bool> { installed().then(|| there(CLASSES)) }
pub fn set(on: bool) {
    let (true, Ok(exe)) = (installed(), std::env::current_exe()) else { return };
    let Ok((own, _)) = user().create_subkey(OWN) else { return };
    if on { let _ = own.delete_value(OFF); let _ = write(CLASSES, &exe.display().to_string()); } else { let _ = own.set_value(OFF, &1u32); erase(CLASSES) }
}
/// What the installer runs, also for an update.
pub fn add() { show_icon(); if !user().open_subkey(OWN).is_ok_and(|k| k.get_raw_value(OFF).is_ok()) { set(true) } }

/// The taskbar keeps drawing the icon it had before an update until it is told about each thing that has a new one. Saying that "something changed" is not enough.
fn show_icon() {
    use windows_sys::Win32::UI::Shell::{SHCNE_UPDATEITEM, SHCNF_FLUSH, SHCNF_PATHW, SHChangeNotify};
    let (true, Ok(exe)) = (installed(), std::env::current_exe()) else { return };
    let links = [("APPDATA", r"Microsoft\Windows\Start Menu\Programs\shellBay.lnk"), ("APPDATA", r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\shellBay.lnk"), ("USERPROFILE", r"Desktop\shellBay.lnk")];
    for f in links.iter().filter_map(|(of, rest)| Some(PathBuf::from(std::env::var_os(of)?).join(rest))).filter(|f| f.is_file()).chain([exe]) {
        let name = super::open::wide(&f);
        unsafe { SHChangeNotify(SHCNE_UPDATEITEM as i32, SHCNF_PATHW | SHCNF_FLUSH, name.as_ptr().cast(), std::ptr::null()) }
    }
}

/// The folder Explorer names. It ends a drive with \" and that reads as a quote.
pub fn folder_of(said: &str) -> Option<PathBuf> {
    let said = said.trim_end_matches('"');
    let folder = PathBuf::from(if said.ends_with(':') { format!("{said}\\") } else { said.to_owned() });
    (folder.is_absolute() && folder.is_dir()).then_some(folder)
}

#[test]
fn the_menu_is_written_and_taken_away_whole() {
    let place = format!(r"Software\shellBay test {}", std::process::id());
    write(&place, r"C:\Programs\shellBay\a.exe").unwrap();
    assert!(there(&place));
    let line: String = user().open_subkey(format!(r"{place}\Drive\shell\shellBay\command")).unwrap().get_value("").unwrap();
    assert_eq!(line, r#""C:\Programs\shellBay\a.exe" --open "%V""#);
    let one = |p: &str| user().open_subkey(format!(r"{place}\{p}\shell\shellBay")).unwrap().get_value::<String, _>(ONE).is_ok();
    assert!(one("Directory") && one("Drive") && !one(r"Directory\Background"), "nothing is selected in empty space");
    erase(&place);
    assert!(!there(&place) && user().open_subkey(format!(r"{place}\Drive\shell\shellBay")).is_err());
    user().delete_subkey_all(place).unwrap();
}
#[test]
fn explorer_names_a_folder() {
    let temp = std::env::temp_dir();
    assert_eq!(folder_of(&temp.display().to_string()), Some(temp.clone()));
    assert_eq!(folder_of("C:\""), Some(r"C:\".into()));
    assert!(folder_of("relative").is_none() && folder_of(&temp.join("not there at all").display().to_string()).is_none());
}
