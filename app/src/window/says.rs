//! What a program that runs by itself prints. It goes to a file, or to a console nobody sees, and both can be read without the program noticing.
use crate::{base::{home::NO_WINDOW, win::{self, Processes}}, re};
use serde::{Deserialize, Serialize};
use std::{fs::{self, File}, io::{Read, Seek, SeekFrom, Write}, os::windows::{ffi::OsStringExt, io::{AsRawHandle, FromRawHandle, OwnedHandle}, process::CommandExt}, path::PathBuf, process::{Command, Stdio}, ptr::{null, null_mut}, time::{Duration, Instant}};
use windows_sys::Win32::{Foundation::{GENERIC_READ, GENERIC_WRITE, INVALID_HANDLE_VALUE}, Storage::FileSystem::{CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_TYPE_DISK, GetFileType, GetFinalPathNameByHandleW, OPEN_EXISTING}, System::Console::{AttachConsole, CONSOLE_SCREEN_BUFFER_INFO, COORD, FreeConsole, GetConsoleScreenBufferInfo, ReadConsoleOutputCharacterW}};

#[derive(Serialize, Deserialize, Default, Debug, PartialEq)]
pub struct Says { text: String, /** The file it was read from. None for a console. */ file: Option<String>, /** Nothing it prints can be read from here. */ hidden: bool }

const MOST_READ: u64 = 128 << 10;
const MOST_LINES: i32 = 1000;
const WAIT: Duration = Duration::from_secs(4);

/// Asked of a process of its own: a program belongs to one console at a time, and asking about another program's pipe can wait forever.
pub fn of(pid: u32, began: &str) -> Option<Says> {
    if win::started(pid)?.to_string() != began { return None }
    let mut c = Command::new(std::env::current_exe().ok()?).args(["--what-it-prints", &pid.to_string()]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).creation_flags(NO_WINDOW).spawn().ok()?;
    let mut out = c.stdout.take()?;
    let text = std::thread::spawn(move || { let mut b = vec![]; let _ = out.read_to_end(&mut b); b });
    let late = Instant::now() + WAIT;
    while c.try_wait().ok()?.is_none() { if Instant::now() > late { let _ = c.kill(); let _ = c.wait(); return Some(Says { hidden: true, ..Says::default() }) } std::thread::sleep(Duration::from_millis(15)) }
    serde_json::from_slice(&text.join().ok()?).ok()
}

/// The whole life of that process.
pub fn run() {
    let Some(pid) = std::env::args().nth(2).and_then(|a| a.parse().ok()) else { return };
    // taken first, because another console changes where things are printed
    let mut to = std::io::stdout().as_raw_handle();
    let mut own = null_mut();
    unsafe { use windows_sys::Win32::{Foundation::{DUPLICATE_SAME_ACCESS, DuplicateHandle}, System::Threading::GetCurrentProcess}; if DuplicateHandle(GetCurrentProcess(), to, GetCurrentProcess(), &mut own, 0, 0, DUPLICATE_SAME_ACCESS) != 0 { to = own } }
    let says = read(pid);
    let mut out = unsafe { File::from_raw_handle(to) };
    let _ = out.write_all(&serde_json::to_vec(&says).unwrap_or_default());
}

fn read(pid: u32) -> Says {
    // a shell around it may have sent it to a file
    let all = Processes::now();
    for p in std::iter::once(pid).chain(all.under(pid)).take(8) {
        for file in win::printed_to(p).into_iter().filter_map(file_of) {
            if let Some(text) = end_of(&file) { return Says { text, file: Some(file.display().to_string()), hidden: false } }
        }
    }
    console(pid).map_or(Says { hidden: true, ..Says::default() }, |text| Says { text, file: None, hidden: false })
}
fn file_of(h: OwnedHandle) -> Option<PathBuf> {
    unsafe {
        if GetFileType(h.as_raw_handle()) != FILE_TYPE_DISK { return None }
        let mut name = [0u16; 2048];
        let n = GetFinalPathNameByHandleW(h.as_raw_handle(), name.as_mut_ptr(), name.len() as u32, 0) as usize;
        (n > 0 && n < name.len()).then(|| PathBuf::from(std::ffi::OsString::from_wide(&name[..n]).to_string_lossy().trim_start_matches(r"\\?\").to_owned()))
    }
}
fn end_of(file: &PathBuf) -> Option<String> {
    let mut f = fs::File::open(file).ok()?;
    let size = f.metadata().ok()?.len();
    f.seek(SeekFrom::Start(size.saturating_sub(MOST_READ))).ok()?;
    let mut b = vec![];
    f.take(MOST_READ).read_to_end(&mut b).ok()?;
    // Windows PowerShell writes two bytes for each letter
    let two = b.len() > 3 && b.iter().skip(1).step_by(2).take(200).filter(|c| **c == 0).count() * 3 > b.len().min(400) / 2;
    let text = if two { let odd = usize::from(b[0] == 0); String::from_utf16_lossy(&b[odd..].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>()) } else { String::from_utf8_lossy(&b).into_owned() };
    let text = text.trim_start_matches('\u{feff}');
    Some(clean(if size > MOST_READ { text.split_once('\n').map_or(text, |t| t.1) } else { text }))
}
/// Without colors, and with only the last state of a line that was drawn again and again.
fn clean(text: &str) -> String {
    let text = re!(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]|\x1b.").replace_all(text, "");
    let lines: Vec<String> = text.lines().map(|l| l.trim_end_matches('\r').rsplit('\r').next().unwrap_or("").chars().filter(|c| *c == '\t' || !c.is_control()).collect::<String>().trim_end().to_owned()).collect();
    lines[lines.len().saturating_sub(MOST_LINES as usize)..].join("\n").trim_end().to_owned()
}
fn console(pid: u32) -> Option<String> {
    unsafe {
        FreeConsole();
        if AttachConsole(pid) == 0 { return None }
        let name: Vec<u16> = "CONOUT$\0".encode_utf16().collect();
        let h = CreateFileW(name.as_ptr(), GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, null(), OPEN_EXISTING, 0, null_mut());
        let mut lines = None;
        if h != INVALID_HANDLE_VALUE {
            let h = OwnedHandle::from_raw_handle(h);
            let mut at: CONSOLE_SCREEN_BUFFER_INFO = std::mem::zeroed();
            if GetConsoleScreenBufferInfo(h.as_raw_handle(), &mut at) != 0 {
                let last = at.dwCursorPosition.Y as i32;
                lines = Some((last.saturating_sub(MOST_LINES).max(0)..=last).map(|y| {
                    let (mut row, mut got) = (vec![0u16; at.dwSize.X as usize], 0);
                    ReadConsoleOutputCharacterW(h.as_raw_handle(), row.as_mut_ptr(), row.len() as u32, COORD { X: 0, Y: y as i16 }, &mut got);
                    String::from_utf16_lossy(&row[..(got as usize).min(row.len())]).trim_end_matches([' ', '\0']).to_owned()
                }).collect::<Vec<_>>());
            }
        }
        FreeConsole();
        lines.map(|l| l.join("\n").trim_end().to_owned())
    }
}

#[test]
fn what_is_in_a_file_is_readable() {
    assert_eq!(clean("\x1b[32mready\x1b[0m\r\n10%\r50%\r100%\r\n\r\n"), "ready\n100%");
    let f = std::env::temp_dir().join(format!("shellbay-test-says-{}.log", std::process::id()));
    fs::write(&f, "one\ntwo\n").unwrap();
    assert_eq!(end_of(&f).as_deref(), Some("one\ntwo"));
    fs::write(&f, "\u{feff}listening on 80\r\n".encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<_>>()).unwrap();
    assert_eq!(end_of(&f).as_deref(), Some("listening on 80"));
    fs::write(&f, "x".repeat(99).repeat(2000) + "\nlast\n").unwrap();
    assert_eq!(end_of(&f).as_deref(), Some("last"));
    fs::remove_file(f).unwrap();
}
