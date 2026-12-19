//! Opening files and addresses outside shellBay.
use crate::{base::home::user_folder, re};
use std::{ffi::OsStr, os::windows::{ffi::OsStrExt, process::CommandExt}, path::{Component, Path, PathBuf}, process::Command, ptr::{null, null_mut}};
use windows_sys::Win32::UI::{Shell::{ASSOCF_NONE, ASSOCSTR_EXECUTABLE, AssocIsDangerous, AssocQueryStringW, ShellExecuteW}, WindowsAndMessaging::SW_SHOWNORMAL};

pub fn wide(s: impl AsRef<OsStr>) -> Vec<u16> { s.as_ref().encode_wide().chain([0]).collect() }

/// A path without ".." or "." in it, going by its text only.
pub fn resolve(cwd: &Path, name: &str) -> PathBuf {
    let mut out = PathBuf::new();
    for c in cwd.join(name).components() { match c { Component::ParentDir => { out.pop(); } Component::CurDir => {} c => out.push(c) } }
    out
}
pub fn on_this_pc(file: &Path) -> bool { re!(r"^[A-Za-z]:\\[^:]*$").is_match(&*file.to_string_lossy()).unwrap_or(false) }

/// Where a printed file name points, or None for anything not plainly on this PC. Network paths can leak the Windows sign-in.
pub fn target_of(cwd: &str, text: &str) -> Option<PathBuf> {
    if text.len() > 4096 || text.contains('\0') { return None }
    // file:///M:/a%20b.png is a file too
    let text = match text.get(..8) { Some(p) if p.eq_ignore_ascii_case("file:///") => unescape(&text[7..]), _ => text.to_owned() };
    // Codex links to /M:/a.html, with a slash before the drive
    let text = re!(r"^[\\/]+([A-Za-z]:[\\/])").replace(&text, "$1").into_owned();
    let name = re!(r"(?::\d+){1,2}$").replace(&text, "").into_owned();
    if name.is_empty() || re!(r"^[\\/]{2}").is_match(&name).unwrap_or(true) { return None }
    let name = if name.starts_with("~/") || name.starts_with("~\\") { user_folder().join(&name[2..]).display().to_string() } else { name };
    Some(resolve(Path::new(cwd), &name)).filter(|f| on_this_pc(f))
}

/// %20 and the like as the letters they stand for.
fn unescape(t: &str) -> String {
    let (b, mut out, mut i) = (t.as_bytes(), Vec::with_capacity(t.len()), 0);
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16);
        if b[i] == b'%' && i + 2 < b.len() { if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) { out.push((h * 16 + l) as u8); i += 3; continue } }
        out.push(b[i]); i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}
/// The address to open in the browser, or None if it is not an ordinary web address.
pub fn web_address(text: &str) -> Option<String> { tauri::Url::parse(text).ok().filter(|u| matches!(u.scheme(), "http" | "https")).map(Into::into) }

/// Mentioning one of these is showing it.
const SHOWN: &str = " png jpg jpeg gif webp bmp svg tif tiff heic avif pdf docx doc xlsx xls pptx ppt odt ods odp rtf epub mp4 mov webm mkv avi mp3 wav m4a ogg flac psd drawio excalidraw gdesign ";
/// Agents mention these all the time. They count when the agent linked to it, wrote it, or it changed during the chat.
const MAYBE: &str = " html htm md txt csv tsv ";
/// Programs of some kind. Windows' own list of dangerous kinds leaves most of them out.
const RUNS: &str = " py pyw pyz js jse mjs cjs ts ps1 psm1 sh bash rb pl php jar ahk lua go rs jnlp application appref-ms diagcab diagcfg diagpkg ";
/// What an agent builds for a person. It is shown in its folder and never opened, because some of these run.
const BUILT: &str = " apk aab ipa exe msi msix appx zip 7z rar tar gz tgz whl nupkg vsix iso dmg deb rpm crx xpi ttf otf woff2 stl step 3mf blend glb gltf ";
pub fn kind(file: &Path) -> String { format!(" {} ", file.extension().unwrap_or_default().to_string_lossy().to_lowercase()) }
pub fn shown(file: &Path) -> bool { SHOWN.contains(&kind(file)) || settings(file) }
/// .env and .env.local and the like, where an agent tells you to put your keys. shellBay never reads them.
fn settings(file: &Path) -> bool { file.file_name().is_some_and(|n| { let n = n.to_string_lossy().to_lowercase(); n == ".env" || n.starts_with(".env.") }) }
/// True for pictures, documents, sound and video on this PC. Never for anything that runs when opened.
pub fn viewable(file: &Path) -> bool { on_this_pc(file) && (shown(file) || MAYBE.contains(&kind(file))) }

pub fn built(file: &Path) -> bool { on_this_pc(file) && BUILT.contains(&kind(file)) }

fn execute(what: &OsStr) -> bool {
    let (verb, what) = (wide("open"), wide(what));
    unsafe { ShellExecuteW(null_mut(), verb.as_ptr(), what.as_ptr(), null(), null(), SW_SHOWNORMAL) as isize > 32 }
}
/// Shows a folder in Explorer.
pub fn folder(dir: &Path) { if dir.is_dir() && on_this_pc(dir) { execute(dir.as_os_str()); } }
pub fn browse(url: &str) { if let Some(u) = web_address(url) { execute(OsStr::new(&u)); } }

fn ending(file: &Path) -> Vec<u16> { wide(format!(".{}", file.extension().unwrap_or_default().to_string_lossy())) }
/// The program Windows opens this kind of file with.
fn program(file: &Path) -> String {
    let (mut out, mut n) = ([0u16; 1024], 1024);
    let found = unsafe { AssocQueryStringW(ASSOCF_NONE, ASSOCSTR_EXECUTABLE, ending(file).as_ptr(), null(), out.as_mut_ptr(), &mut n) } == 0;
    if found { String::from_utf16_lossy(&out[..(n as usize).saturating_sub(1).min(1024)]) } else { String::new() }
}
pub fn system(name: &str) -> PathBuf { PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())).join("System32").join(name) }
/// The file itself, when the name is a link.
pub fn real(file: &Path) -> Option<PathBuf> { std::fs::canonicalize(file).ok().map(|f| PathBuf::from(f.display().to_string().trim_start_matches(r"\\?\"))).filter(|f| on_this_pc(f)) }

/// Shows a file in its folder, or a folder.
pub fn reveal(file: &Path) {
    if file.is_dir() { return folder(file) }
    let explorer = PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())).join("explorer.exe");
    let _ = Command::new(explorer).raw_arg(format!("/select,\"{}\"", file.display())).spawn();
}
/// Opens a picture or document with what Windows uses for it, or asks which program to use.
pub fn view(file: &Path, ask: bool) -> Result<(), String> {
    if let Some(r) = real(file).filter(|r| r.is_dir() || built(r) || built(file)) { reveal(&r); return Ok(()) }
    // a link could lead to a program or to another PC
    let Some(real) = real(file).filter(|r| viewable(r) && viewable(file)) else { return Err("That file cannot be opened from here".into()) };
    if ask || !execute(real.as_os_str()) { let _ = Command::new(system("OpenWith.exe")).arg(&real).spawn(); }
    Ok(())
}
/// Opens any file to look at. It is never run: code goes to Notepad.
pub fn look_at(file: &Path) {
    if view(file, false).is_ok() { return }
    let Some(real) = real(file) else { return };
    let with = program(&real).to_lowercase();
    let runs = RUNS.contains(&kind(&real)) || unsafe { AssocIsDangerous(ending(&real).as_ptr()) } != 0;
    // Visual Studio Code puts itself down for many kinds of file, and is not wanted
    let own = !runs && !with.is_empty() && !with.ends_with("\\code.exe") && !with.ends_with("\\openwith.exe");
    if !(own && execute(real.as_os_str())) { let _ = Command::new(system("notepad.exe")).arg(&real).spawn(); }
}

#[test]
fn only_plain_files_on_this_pc_are_targets() {
    let t = |s: &str| target_of(r"C:\work\a", s).map(|p| p.display().to_string());
    assert_eq!(t("src/b.ts:12:3").as_deref(), Some(r"C:\work\a\src\b.ts"));
    assert_eq!(t("../c.md").as_deref(), Some(r"C:\work\c.md"));
    // Codex links to a file with a slash before the drive, and some agents write it as a file address
    assert_eq!(t("/M:/Projects/out/figure-squat.html").as_deref(), Some(r"M:\Projects\out\figure-squat.html"));
    assert_eq!(t("file:///M:/Projects/out/a%20b.png").as_deref(), Some(r"M:\Projects\out\a b.png"));
    for bad in [r"\\server\x.txt", "//server/x.txt", "a.txt:stream", "", "x\0y"] { assert_eq!(t(bad), None, "{bad}") }
    // settings files an agent tells you to fill in
    assert!(viewable(Path::new(r"C:\w\.env.local")) && viewable(Path::new(r"C:\w\.ENV")) && !viewable(Path::new(r"C:\w\my.env.local")) && !viewable(Path::new(r"C:\w\.envrc")));
    assert!(viewable(Path::new(r"C:\a.PNG")) && !viewable(Path::new(r"C:\a.exe")) && !viewable(Path::new(r"C:\a.png:x.exe")));
    assert_eq!((web_address("https://a.b/c"), web_address("file:///c:/x"), web_address("javascript:1")), (Some("https://a.b/c".into()), None, None));
}
