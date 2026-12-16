//! One program in a Windows console, through the newer console library that ships with shellBay.
use super::launch::Env;
use crate::base::{types::Size, win};
use std::{collections::HashSet, ffi::{OsStr, c_void}, fs::File, io::{self, Read, Write}, mem::{transmute, zeroed}, os::windows::{ffi::OsStrExt, io::{AsRawHandle, FromRawHandle, OwnedHandle}}, path::Path, ptr::{null, null_mut}, sync::{Arc, Condvar, Mutex, OnceLock, mpsc}};
use windows_sys::{Win32::{Foundation::{HANDLE, INVALID_HANDLE_VALUE}, System::{Console::COORD, LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_WITH_ALTERED_SEARCH_PATH}, Pipes::CreatePipe, Threading::*}}, core::PCWSTR};

type Console = *mut c_void;
struct Library {
    create: unsafe extern "system" fn(COORD, HANDLE, HANDLE, u32, *mut Console) -> i32,
    resize: unsafe extern "system" fn(Console, COORD) -> i32,
    close: unsafe extern "system" fn(Console),
}
fn wide(s: impl AsRef<OsStr>) -> Vec<u16> { s.as_ref().encode_wide().chain([0]).collect() }

/// The library beside the program, or the one in Windows when it is missing.
fn library() -> io::Result<&'static Library> {
    static LIB: OnceLock<Option<Library>> = OnceLock::new();
    LIB.get_or_init(|| unsafe {
        let load = |file: &OsStr, prefix: &str| {
            let dll = LoadLibraryExW(wide(file).as_ptr(), null_mut(), LOAD_WITH_ALTERED_SEARCH_PATH);
            if dll.is_null() { return None }
            let find = |name: &str| GetProcAddress(dll, format!("{prefix}{name}\0").as_ptr());
            Some(Library { create: transmute(find("CreatePseudoConsole")?), resize: transmute(find("ResizePseudoConsole")?), close: transmute(find("ClosePseudoConsole")?) })
        };
        let own = std::env::current_exe().ok().and_then(|e| Some(e.parent()?.join("conpty").join("conpty.dll"))).filter(|f| f.exists());
        own.and_then(|f| load(f.as_os_str(), "Conpty")).or_else(|| load(OsStr::new(r"C:\Windows\System32\kernel32.dll"), ""))
    }).as_ref().ok_or_else(|| io::Error::other("Windows has no console library"))
}

/// Slows a program down while its output is not being taken.
#[derive(Default)]
pub struct Gate { /** How much was passed on and not taken yet. Below zero when it is taken before it is counted, which can happen. */ state: Mutex<(isize, HashSet<String>)>, moved: Condvar }
const PAUSE_AT: isize = 1_000_000;
impl Gate {
    fn pass(&self, n: usize) {
        let mut s = self.state.lock().unwrap();
        s.0 += n as isize;
        while s.0 > PAUSE_AT || !s.1.is_empty() { s = self.moved.wait(s).unwrap() }
    }
    pub fn taken(&self, n: usize) { self.state.lock().unwrap().0 -= n as isize; self.moved.notify_all() }
    pub fn hold(&self, reason: &str, on: bool) {
        let mut s = self.state.lock().unwrap();
        if on { s.1.insert(reason.into()); } else { s.1.remove(reason); }
        self.moved.notify_all();
    }
    /// Lets everything through, so that nothing is left waiting at the end.
    pub fn open(&self) { let mut s = self.state.lock().unwrap(); s.1.clear(); s.0 = 0; self.moved.notify_all() }
}

/// A console is closed exactly once, by whoever gets to it first.
struct Closer(Mutex<Option<usize>>);
impl Closer { fn close(&self) { if let Some(c) = self.0.lock().unwrap().take() && let Ok(l) = library() { unsafe { (l.close)(c as Console) } } } }

pub struct Pty { pub pid: u32, pub gate: Arc<Gate>, input: mpsc::Sender<Vec<u8>>, console: Arc<Closer> }
impl Pty {
    /// "output" and then "over", with the exit code, are called from a thread of their own.
    pub fn start(file: &Path, args: &[String], cwd: &str, env: &Env, size: Size, output: impl Fn(String) + Send + 'static, over: impl FnOnce(i64) + Send + 'static) -> io::Result<Self> {
        let lib = library()?;
        unsafe {
            let (mut in_read, mut in_write, mut out_read, mut out_write): (HANDLE, HANDLE, HANDLE, HANDLE) = zeroed();
            if CreatePipe(&mut in_read, &mut in_write, null(), 0) == 0 { return Err(io::Error::last_os_error()) }
            let (_theirs_in, mut ours_in) = (OwnedHandle::from_raw_handle(in_read), File::from_raw_handle(in_write));
            if CreatePipe(&mut out_read, &mut out_write, null(), 0) == 0 { return Err(io::Error::last_os_error()) }
            let (mut ours_out, theirs_out) = (File::from_raw_handle(out_read), OwnedHandle::from_raw_handle(out_write));
            let mut console: Console = null_mut();
            let made = (lib.create)(COORD { X: size.cols as i16, Y: size.rows as i16 }, in_read, out_write, 0, &mut console);
            if made < 0 { return Err(io::Error::from_raw_os_error(made)) }
            drop(theirs_out);
            let child = launch(console, file, args, cwd, env);
            let console = Arc::new(Closer(Mutex::new(Some(console as usize))));
            let child = match child { Ok(c) => c, Err(e) => { console.close(); return Err(e) } };
            let pid = GetProcessId(child.as_raw_handle());
            let (input, typed) = mpsc::channel::<Vec<u8>>();
            std::thread::spawn(move || while let Ok(b) = typed.recv() { if ours_in.write_all(&b).is_err() { break } });
            let gate: Arc<Gate> = Arc::default();
            let passing = gate.clone();
            let reader = std::thread::spawn(move || {
                let (mut b, mut kept) = (vec![0; 64 << 10], vec![]);
                while let Ok(n @ 1..) = ours_out.read(&mut b) {
                    kept.extend_from_slice(&b[..n]);
                    // a letter can be cut in two
                    let whole = match std::str::from_utf8(&kept) { Err(e) if e.error_len().is_none() => e.valid_up_to(), _ => kept.len() };
                    let text = String::from_utf8_lossy(&kept[..whole]).into_owned();
                    kept.drain(..whole);
                    if !text.is_empty() { let n = text.len(); output(text); passing.pass(n) }
                }
            });
            let closing = console.clone();
            std::thread::spawn(move || {
                let mut code = 0u32;
                WaitForSingleObject(child.as_raw_handle(), INFINITE);
                GetExitCodeProcess(child.as_raw_handle(), &mut code);
                closing.close(); // its last output comes out before the reader ends
                let _ = reader.join();
                over(code as i32 as i64);
            });
            Ok(Self { pid, gate, input, console })
        }
    }
    pub fn write(&self, text: &str) { let _ = self.input.send(text.as_bytes().to_vec()); }
    pub fn resize(&self, size: Size) {
        let c = self.console.0.lock().unwrap();
        if let (Some(c), Ok(l)) = (*c, library()) { unsafe { (l.resize)(c as Console, COORD { X: size.cols as i16, Y: size.rows as i16 }); } }
    }
    /// Ends the program and what it started, except programs with a window of their own. "over" is called when that is done.
    pub fn kill(&self) {
        let (pid, gate, console) = (self.pid, self.gate.clone(), self.console.clone());
        std::thread::spawn(move || {
            gate.open();
            win::end_tree(pid);
            std::thread::sleep(std::time::Duration::from_millis(1500));
            console.close();
        });
    }
}

/// Puts arguments together the way Windows programs take them apart.
fn command_line(file: &Path, args: &[String]) -> String {
    let quote = |a: &str| {
        if !a.is_empty() && !a.contains([' ', '\t', '\n', '\r', '"']) { return a.to_owned() }
        let (mut out, mut slashes) = (String::from("\""), 0);
        for c in a.chars() {
            match c { '\\' => slashes += 1, '"' => { out += &"\\".repeat(slashes + 1); slashes = 0 } _ => slashes = 0 }
            out.push(c);
        }
        out + &"\\".repeat(slashes) + "\""
    };
    std::iter::once(quote(&file.display().to_string())).chain(args.iter().map(|a| quote(a))).collect::<Vec<_>>().join(" ")
}

unsafe fn launch(console: Console, file: &Path, args: &[String], cwd: &str, env: &Env) -> io::Result<OwnedHandle> {
    unsafe {
        let mut need = 0;
        InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut need);
        let mut list = vec![0usize; need.div_ceil(size_of::<usize>())];
        let mut info: STARTUPINFOEXW = zeroed();
        info.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        // otherwise the program could write to wherever this process writes
        info.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        (info.StartupInfo.hStdInput, info.StartupInfo.hStdOutput, info.StartupInfo.hStdError) = (INVALID_HANDLE_VALUE, INVALID_HANDLE_VALUE, INVALID_HANDLE_VALUE);
        info.lpAttributeList = list.as_mut_ptr().cast();
        if InitializeProcThreadAttributeList(info.lpAttributeList, 1, 0, &mut need) == 0 { return Err(io::Error::last_os_error()) }
        if UpdateProcThreadAttribute(info.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize, console, size_of::<Console>(), null_mut(), null()) == 0 { return Err(io::Error::last_os_error()) }
        let block: Vec<u16> = env.iter().filter(|(k, v)| !k.contains('\0') && !v.contains('\0')).flat_map(|(k, v)| wide(format!("{k}={v}"))).chain([0]).collect();
        let (mut line, cwd) = (wide(command_line(file, args)), wide(cwd));
        let mut made: PROCESS_INFORMATION = zeroed();
        let ok = CreateProcessW(null(), line.as_mut_ptr(), null(), null(), 0, EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT, block.as_ptr().cast(), cwd.as_ptr() as PCWSTR, &info.StartupInfo, &mut made);
        let e = io::Error::last_os_error();
        DeleteProcThreadAttributeList(info.lpAttributeList);
        if ok == 0 { return Err(e) }
        drop(OwnedHandle::from_raw_handle(made.hThread));
        Ok(OwnedHandle::from_raw_handle(made.hProcess))
    }
}

#[test]
fn arguments_survive_quoting() {
    assert_eq!(command_line(Path::new(r"C:\a b\x.exe"), &["".into(), r#"say "hi""#.into(), r"C:\dir x\".into(), "plain".into()]), r#""C:\a b\x.exe" "" "say \"hi\"" "C:\dir x\\" plain"#);
}

#[test]
fn output_can_be_taken_before_it_is_counted() {
    let g = Gate::default();
    g.taken(10);
    g.pass(10);
    assert_eq!(g.state.lock().unwrap().0, 0);
}
