//! Which PowerShell runs the sessions.
//!
//! Windows keeps every PowerShell from the Microsoft Store in one container. When one of them is ended while it is still starting, whoever started it,
//! Windows can take the whole container down, and every session with it. So shellBay runs a copy of its own, which is in no container.
use crate::base::{home::home, start::installed};
use std::{env, fs, io, os::windows::{fs::OpenOptionsExt, io::AsRawHandle}, path::{Path, PathBuf}, sync::Mutex};
use windows_sys::Win32::{Storage::FileSystem::{FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT}, System::IO::DeviceIoControl};

/// PowerShell 7 when there is one, otherwise the one in Windows. The first call can take some seconds, while the copy is made.
pub fn powershell() -> PathBuf {
    let path = env::var_os("PATH").unwrap_or_default();
    // the Microsoft Store version is a link that exists() says is missing
    let found = ["pwsh.exe", "powershell.exe"].iter().find_map(|n| env::split_paths(&path).map(|d| d.join(n)).find(|f| f.is_absolute() && f.symlink_metadata().is_ok())).unwrap_or_else(|| "powershell.exe".into());
    let Some(real) = store_app(&found) else { return found };
    copies().and_then(|to| own_copy(&real, &to).ok()).unwrap_or(found)
}

/// Where the copies go. SHELLBAY_POWERSHELL is for the tests, which share one.
fn copies() -> Option<PathBuf> {
    if let Some(d) = env::var_os("SHELLBAY_POWERSHELL") { return Some(d.into()) }
    let keeper = env::current_exe().is_ok_and(|e| e.file_stem().is_some_and(|n| n == "shellbay-keeper"));
    (keeper || installed()).then(|| home().join("powershell"))
}

/// The program that a link from the Microsoft Store leads to.
fn store_app(link: &Path) -> Option<PathBuf> {
    const READ: u32 = 0x0009_00a8; // FSCTL_GET_REPARSE_POINT
    const APP_LINK: u32 = 0x8000_001b;
    let f = fs::OpenOptions::new().access_mode(0).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS).open(link).ok()?;
    let (mut b, mut got) = (vec![0u8; 16 << 10], 0);
    if unsafe { DeviceIoControl(f.as_raw_handle(), READ, std::ptr::null(), 0, b.as_mut_ptr().cast(), b.len() as u32, &mut got, std::ptr::null_mut()) } == 0 { return None }
    b.truncate(got as usize);
    if u32::from_le_bytes(b.get(..4)?.try_into().ok()?) != APP_LINK { return None }
    // after the head and a version: the package, the app and the program, each ending in a zero
    let text: Vec<u16> = b.get(12..)?.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    text.split(|c| *c == 0).nth(2).map(|t| PathBuf::from(String::from_utf16_lossy(t))).filter(|p| p.is_absolute())
}

/// The copy of this version, made when it is missing. Copies of other versions are removed once nothing runs from them.
fn own_copy(real: &Path, to: &Path) -> io::Result<PathBuf> {
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let (from, exe) = (real.parent().ok_or(io::ErrorKind::NotFound)?, real.file_name().ok_or(io::ErrorKind::NotFound)?);
    let dir = to.join(from.file_name().ok_or(io::ErrorKind::NotFound)?);
    if dir.join(exe).exists() { return Ok(dir.join(exe)) }
    for old in fs::read_dir(to).into_iter().flatten().flatten().map(|e| e.path()) {
        // one that still runs cannot be removed, and stays whole
        if fs::remove_file(old.join(exe)).is_ok() { let _ = fs::remove_dir_all(old); }
    }
    let part = dir.with_extension(format!("part{}", std::process::id()));
    let done = copy_all(from, &part).and_then(|_| fs::rename(&part, &dir));
    let _ = fs::remove_dir_all(&part);
    // another start may have got there first
    if dir.join(exe).exists() { Ok(dir.join(exe)) } else { done.map(|_| dir.join(exe)) }
}
fn copy_all(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for e in fs::read_dir(from)? {
        let e = e?;
        let to = to.join(e.file_name());
        if e.file_type()?.is_dir() { copy_all(&e.path(), &to)? } else {
            // only what is in the file: the Store's own marks and rights stay behind
            io::copy(&mut fs::File::open(e.path())?, &mut fs::File::create(to)?)?;
        }
    }
    Ok(())
}

#[test]
fn a_copy_is_whole_and_older_ones_go() {
    let dir = env::temp_dir().join(format!("shellbay-test-shell-{}", std::process::id()));
    let (from, to) = (dir.join("App_7.2"), dir.join("copies"));
    fs::create_dir_all(from.join("Modules")).unwrap();
    for (f, t) in [("pwsh.exe", "new"), (r"Modules\a.psm1", "x")] { fs::write(from.join(f), t).unwrap() }
    fs::create_dir_all(to.join("App_7.1")).unwrap();
    fs::write(to.join("App_7.1").join("pwsh.exe"), "old").unwrap();
    let made = own_copy(&from.join("pwsh.exe"), &to).unwrap();
    assert_eq!((made.clone(), fs::read_to_string(made.with_file_name("Modules").join("a.psm1")).unwrap()), (to.join("App_7.2").join("pwsh.exe"), "x".into()));
    assert_eq!(fs::read_dir(&to).unwrap().count(), 1);
    assert!(own_copy(&dir.join("missing").join("pwsh.exe"), &to).is_err());
    assert_eq!(store_app(&from.join("pwsh.exe")), None);
    fs::remove_dir_all(dir).unwrap();
}
