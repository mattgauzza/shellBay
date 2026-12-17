//! The programs a file can be opened with.
use super::open::{built, kind, on_this_pc, real, shown, system, wide};
use serde::Serialize;
use std::{path::{Path, PathBuf}, process::Command};
use windows::{Win32::{System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoTaskMemFree, CoUninitialize, IDataObject}, UI::Shell::{ASSOC_FILTER_RECOMMENDED, BHID_DataObject, IAssocHandler, IShellItem, SHAssocEnumHandlers, SHCreateItemFromParsingName}}, core::{PCWSTR, PWSTR}};

#[derive(Serialize, Debug)]
pub struct Program { /** What it is asked for by. */ id: String, name: String }

const DOCS: &str = "gauzzaDocs";
/// What gauzzaDocs shows as more than plain text. It opens any text file too.
const DOCS_KINDS: &str = " html htm md markdown docx xlsx csv tsv pptx gdesign pdf png jpg jpeg ";
/// These would run a file instead of showing it. Visual Studio Code puts itself down for many kinds of file, and is not wanted.
const NEVER: [&str; 27] = ["code.exe", "code - insiders.exe", "regedit.exe", "mmc.exe", "msiexec.exe", "java.exe", "javaw.exe", "ruby.exe", "perl.exe", "php.exe", "bash.exe", "git-bash.exe", "autohotkey.exe", "wscript.exe", "cscript.exe", "cmd.exe", "powershell.exe", "pwsh.exe", "mshta.exe", "python.exe", "pythonw.exe", "py.exe", "pyw.exe", "node.exe", "rundll32.exe", "openwith.exe", "wsl.exe"];

/// gauzzaDocs does not tell Windows that it opens common kinds of file, so Windows does not offer it.
fn docs() -> Option<PathBuf> {
    use winreg::{RegKey, enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE}};
    [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE].into_iter().find_map(|root| {
        let command: String = RegKey::predef(root).open_subkey(r"Software\Classes\gauzzaDocs.gdesign\shell\open\command").ok()?.get_value("").ok()?;
        Some(PathBuf::from(command.strip_prefix('"')?.split('"').next()?)).filter(|f| f.is_file())
    })
}

struct Com(bool);
impl Com { fn new() -> Self { Self(unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok()) } }
impl Drop for Com { fn drop(&mut self) { if self.0 { unsafe { CoUninitialize() } } } }
fn taken(p: windows::core::Result<PWSTR>) -> Option<String> { unsafe { let p = p.ok()?; let t = p.to_string().ok(); CoTaskMemFree(Some(p.0 as *const _)); t } }

/// What Windows suggests for this kind of file. Needs Com.
fn suggested(file: &Path) -> Vec<(Program, IAssocHandler)> {
    let Some(ending) = file.extension() else { return vec![] };
    let ending = wide(format!(".{}", ending.to_string_lossy()));
    let Ok(all) = (unsafe { SHAssocEnumHandlers(PCWSTR(ending.as_ptr()), ASSOC_FILTER_RECOMMENDED) }) else { return vec![] };
    let mut out: Vec<(Program, IAssocHandler)> = vec![];
    while out.len() < 12 {
        let (mut one, mut got) = ([None], 0);
        if unsafe { all.Next(&mut one, Some(&mut got)) }.is_err() || got == 0 { break }
        let [Some(h)] = one else { break };
        let (Some(id), Some(name)) = (taken(unsafe { h.GetName() }), taken(unsafe { h.GetUIName() })) else { continue };
        let exe = id.rsplit('\\').next().unwrap_or("").to_lowercase();
        if NEVER.contains(&exe.as_str()) || exe == "gauzzadocs.exe" || out.iter().any(|o| o.0.name == name) { continue }
        out.push((Program { id, name }, h));
    }
    out
}

pub fn programs(file: &Path) -> Vec<Program> {
    if !on_this_pc(file) || built(file) { return vec![] }
    let _com = Com::new();
    let ours = docs().filter(|_| DOCS_KINDS.contains(&kind(file)) || !shown(file)).map(|_| Program { id: DOCS.into(), name: DOCS.into() });
    ours.into_iter().chain(suggested(file).into_iter().map(|s| s.0)).collect()
}

/// Opens a file with one of those, or lets Windows ask which.
pub fn open_with(file: &Path, program: Option<&str>) -> Result<(), String> {
    let file = real(file).filter(|f| f.is_file()).ok_or("That file cannot be opened from here")?;
    let Some(program) = program else { return Command::new(system("OpenWith.exe")).arg(&file).spawn().map(|_| ()).map_err(|e| e.to_string()) };
    if built(&file) { return Err("That file cannot be opened from here".into()) }
    if program == DOCS { return Command::new(docs().ok_or("gauzzaDocs is not installed")?).arg(&file).spawn().map(|_| ()).map_err(|e| e.to_string()) }
    let _com = Com::new();
    let (_, handler) = suggested(&file).into_iter().find(|s| s.0.id == program).ok_or("Windows does not offer that program for this file anymore")?;
    let path = wide(&file);
    let open = || -> windows::core::Result<()> { unsafe {
        let item: IShellItem = SHCreateItemFromParsingName(PCWSTR(path.as_ptr()), None)?;
        let data: IDataObject = item.BindToHandler(None, &BHID_DataObject)?;
        handler.Invoke(&data)
    } };
    open().map_err(|e| format!("It could not be opened: {}", e.message()))
}

#[test]
fn programs_are_offered_and_none_that_would_run_the_file() {
    let all = programs(Path::new(r"C:\a\b.txt"));
    assert!(all.iter().any(|p| p.id != DOCS), "{all:?}");
    for f in [r"C:\a\b.js", r"C:\a\b.ps1", r"C:\a\b.py", r"C:\a\b.md"] { for p in programs(Path::new(f)) { let id = p.id.to_lowercase(); assert!(!NEVER.iter().any(|n| id.ends_with(&format!("\\{n}"))), "{f}: {p:?}") } }
    assert!(programs(Path::new(r"C:\a\b.exe")).is_empty() && programs(Path::new(r"\\server\a.txt")).is_empty());
    assert!(open_with(Path::new(r"C:\a\missing.txt"), Some(DOCS)).is_err());
}
