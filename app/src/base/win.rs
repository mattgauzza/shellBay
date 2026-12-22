//! Questions for Windows about processes.
use std::{collections::{HashMap, HashSet}, ffi::c_void, mem::zeroed, ptr::{null, null_mut}};
use windows_sys::Win32::{Foundation::{CloseHandle, FILETIME, HANDLE, INVALID_HANDLE_VALUE}, System::{Diagnostics::{Debug::ReadProcessMemory, ToolHelp::*}, ProcessStatus::*, Threading::*}};

struct Process(HANDLE);
impl Process {
    fn open(pid: u32, access: u32) -> Option<Self> { let h = unsafe { OpenProcess(access, 0, pid) }; (!h.is_null()).then_some(Self(h)) }
    /// When it began, in Windows' own units. None when it has ended.
    fn began(&self) -> Option<u64> {
        unsafe {
            let (mut made, mut ended, mut a, mut b): (FILETIME, FILETIME, FILETIME, FILETIME) = zeroed();
            let n = |f: FILETIME| (f.dwHighDateTime as u64) << 32 | f.dwLowDateTime as u64;
            (GetProcessTimes(self.0, &mut made, &mut ended, &mut a, &mut b) != 0 && n(ended) == 0).then(|| n(made))
        }
    }
}
impl Drop for Process { fn drop(&mut self) { unsafe { CloseHandle(self.0); } } }

/// When a process began, as Claude records it. None when it is not running.
pub fn started(pid: u32) -> Option<u64> { Process::open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?.began() }

/// The same moment in milliseconds since 1970.
pub fn unix(began: u64) -> i64 { (began / 10_000) as i64 - 11_644_473_600_000 }
/// When Windows started.
pub fn booted() -> i64 { super::now() - unsafe { windows_sys::Win32::System::SystemInformation::GetTickCount64() } as i64 }
/// Windows is ending everything that runs.
pub fn shutting_down() -> bool { use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_SHUTTINGDOWN}; unsafe { GetSystemMetrics(SM_SHUTTINGDOWN) != 0 } }

/// Ends one process, if it is the one that began at that time, and waits a moment for it to be gone.
pub fn end(pid: u32, began: u64) -> bool { end_as(pid, began, 1) }
/// The same, with the code it ends with. A terminal closes by itself after a zero.
pub fn end_as(pid: u32, began: u64, code: u32) -> bool {
    let Some(p) = Process::open(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | PROCESS_SYNCHRONIZE) else { return false };
    p.began() == Some(began) && unsafe { TerminateProcess(p.0, code) != 0 && WaitForSingleObject(p.0, 3000) == 0 }
}

/// Every process there is, with what started it.
pub struct Processes(HashMap<u32, (u32, String)>);
impl Processes {
    pub fn now() -> Self {
        let mut out = HashMap::new();
        unsafe {
            let all = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if all != INVALID_HANDLE_VALUE {
                let mut e: PROCESSENTRY32W = zeroed();
                e.dwSize = size_of::<PROCESSENTRY32W>() as u32;
                let mut more = Process32FirstW(all, &mut e);
                while more != 0 {
                    let end = e.szExeFile.iter().position(|c| *c == 0).unwrap_or(e.szExeFile.len());
                    out.insert(e.th32ProcessID, (e.th32ParentProcessID, String::from_utf16_lossy(&e.szExeFile[..end])));
                    more = Process32NextW(all, &mut e);
                }
                CloseHandle(all);
            }
        }
        Self(out)
    }
    pub fn all(&self) -> impl Iterator<Item = u32> { self.0.keys().copied() }
    pub fn name(&self, pid: u32) -> Option<&str> { self.0.get(&pid).map(|p| p.1.as_str()) }
    /// What started a process, what started that, and so on. A process number can be reused, so something younger is not a parent.
    pub fn above(&self, pid: u32) -> Vec<u32> {
        let (mut out, mut at, mut began) = (vec![], pid, started(pid));
        while let Some(&(parent, _)) = self.0.get(&at) && parent != 0 && !out.contains(&parent) && out.len() < 64 {
            let born = started(parent);
            if born.is_none() || born > began { break }
            out.push(parent);
            (at, began) = (parent, born);
        }
        out
    }
    /// What started it is gone, so it runs by itself.
    pub fn alone(&self, pid: u32) -> bool {
        let Some(&(parent, _)) = self.0.get(&pid) else { return false };
        let Some(began) = started(pid) else { return false };
        parent != 0 && started(parent).map_or(!self.0.contains_key(&parent), |p| p > began)
    }
    /// What a process started itself and still runs.
    pub fn under(&self, pid: u32) -> Vec<u32> { self.tree(pid).into_iter().map(|p| p.0).filter(|p| *p != pid).collect() }
    /// A process and everything it started that is still connected to it, with when each began.
    fn tree(&self, pid: u32) -> Vec<(u32, u64)> { self.tree_without(pid, &HashSet::new()) }
    /// The same, leaving out some processes and everything under them.
    fn tree_without(&self, pid: u32, but: &HashSet<u32>) -> Vec<(u32, u64)> {
        let Some(began) = started(pid) else { return vec![] };
        let mut under: HashMap<u32, Vec<u32>> = HashMap::new();
        for (p, (parent, _)) in &self.0 { under.entry(*parent).or_default().push(*p) }
        let (mut tree, mut at) = (vec![(pid, began)], 0);
        while at < tree.len() {
            let (parent, born) = tree[at];
            // a process number can be reused, so something older than its "parent" is not its child
            for &c in under.get(&parent).into_iter().flatten() { if !but.contains(&c) && let Some(b) = started(c) && b >= born && !tree.iter().any(|t| t.0 == c) { tree.push((c, b)) } }
            at += 1;
        }
        tree
    }
}
/// Ends a process and what it started. A program with a window of its own stays: it can hold work that is not saved, and can be closed there.
pub fn end_tree(pid: u32) { for (p, b) in Processes::now().tree_without(pid, &with_windows()) { end(p, b); } }

/// The processes that show a window.
pub fn with_windows() -> HashSet<u32> {
    use windows_sys::Win32::{Foundation::{HWND, LPARAM}, UI::WindowsAndMessaging::{EnumWindows, GetClassNameW, GetWindowThreadProcessId, IsWindowVisible}};
    unsafe extern "system" fn each(w: HWND, all: LPARAM) -> i32 {
        unsafe {
            let (mut pid, mut class) = (0, [0u16; 64]);
            let n = GetClassNameW(w, class.as_mut_ptr(), 64).max(0) as usize;
            // what runs in a session has one of these, which nobody sees
            if IsWindowVisible(w) != 0 && String::from_utf16_lossy(&class[..n]) != "PseudoConsoleWindow" { GetWindowThreadProcessId(w, &mut pid); (*(all as *mut HashSet<u32>)).insert(pid); }
        }
        1
    }
    let mut all = HashSet::new();
    unsafe { EnumWindows(Some(each), &raw mut all as LPARAM); }
    all
}

/// What a process and everything it started use. Processor time is in milliseconds, all cores together.
#[derive(serde::Serialize)]
pub struct Load { cpu: u64, memory: u64, processes: usize, cores: usize }
impl Load { pub fn memory(&self) -> u64 { self.memory } /** Processor time in all, in milliseconds. */ pub fn cpu(&self) -> u64 { self.cpu } }
pub fn load(pid: u32) -> Option<Load> { load_in(pid, &Processes::now()) }
pub fn load_in(pid: u32, all: &Processes) -> Option<Load> {
    let tree = all.tree(pid);
    let (mut cpu, mut memory) = (0, 0);
    for (p, _) in &tree {
        let Some(h) = Process::open(*p, PROCESS_QUERY_LIMITED_INFORMATION) else { continue };
        unsafe {
            let (mut a, mut b, mut kernel, mut user): (FILETIME, FILETIME, FILETIME, FILETIME) = zeroed();
            let n = |f: FILETIME| (f.dwHighDateTime as u64) << 32 | f.dwLowDateTime as u64;
            if GetProcessTimes(h.0, &mut a, &mut b, &mut kernel, &mut user) != 0 { cpu += (n(kernel) + n(user)) / 10_000 }
            let mut m: PROCESS_MEMORY_COUNTERS_EX = zeroed();
            if K32GetProcessMemoryInfo(h.0, (&raw mut m).cast(), size_of_val(&m) as u32) != 0 { memory += m.PrivateUsage as u64 }
        }
    }
    (!tree.is_empty()).then(|| Load { cpu, memory, processes: tree.len(), cores: std::thread::available_parallelism().map_or(1, |n| n.get()) })
}

#[link(name = "ntdll")]
unsafe extern "system" { fn NtQueryInformationProcess(process: HANDLE, what: i32, out: *mut c_void, size: u32, got: *mut u32) -> i32; }
/// The folder a process is in, from its own memory, which is only read. None when Windows does not allow it.
pub fn folder_of(pid: u32) -> Option<String> { setting(pid, 0x38).map(|f| if f.len() > 3 { f.trim_end_matches('\\').into() } else { f }) }
/// The command a process was started with, read the same way.
pub fn command_of(pid: u32) -> Option<String> { setting(pid, 0x70) }
/// Some of the settings a process was given by what started it, read the same way. It gives them to what it starts, so they say where something came from long after that is gone.
pub fn given(pid: u32, names: &[&str]) -> Vec<Option<String>> {
    let all = environment_of(pid);
    names.iter().map(|n| all.iter().find_map(|(k, v)| k.eq_ignore_ascii_case(n).then(|| v.clone()))).collect()
}
/// The program file a process runs, with its whole path.
pub fn exe_of(pid: u32) -> Option<String> {
    use windows_sys::Win32::System::Threading::QueryFullProcessImageNameW;
    let p = Process::open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
    let (mut name, mut size) = ([0u16; 1024], 1024u32);
    (unsafe { QueryFullProcessImageNameW(p.0, 0, name.as_mut_ptr(), &mut size) } != 0).then(|| String::from_utf16_lossy(&name[..size as usize]))
}
/// Everything a process was given in its environment, from its own memory, which is only read. Empty when Windows does not allow it.
pub fn environment_of(pid: u32) -> Vec<(String, String)> {
    const AT: usize = 0x80;
    const SIZE: usize = 0x3f0;
    const MOST: usize = 256 << 10;
    let text = (|| {
        let p = Process::open(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ)?;
        let (at, size) = (settings_at(&p, AT)?[0], settings_at(&p, SIZE)?[0].min(MOST));
        let mut text = vec![0u16; size / 2];
        (size > 1 && unsafe { ReadProcessMemory(p.0, at as *const c_void, text.as_mut_ptr().cast(), text.len() * 2, null_mut()) } != 0).then_some(text)
    })().unwrap_or_default();
    // names that begin with = are Windows' own, for the folder of each drive
    text.split(|c| *c == 0).map(String::from_utf16_lossy).filter_map(|l| { let (k, v) = l.split_once('=')?; (!k.is_empty()).then(|| (k.to_owned(), v.to_owned())) }).collect()
}
#[test]
fn what_a_process_was_given_can_be_read() {
    let mut c = std::process::Command::new("ping").args(["-n", "20", "127.0.0.1"]).env("SHELLBAY_SESSION", "s-1").stdout(std::process::Stdio::null()).spawn().unwrap();
    let got = given(c.id(), &["shellbay_session", "SHELLBAY_NOTHING"]);
    let _ = c.kill();
    assert_eq!(got, [Some("s-1".to_owned()), None]);
    assert_eq!(given(4, &["PATH"]), [None]);
}
/// Where a 64-bit process sends what it prints and its errors. Asking what those are can wait for a long time when they are pipes.
pub fn printed_to(pid: u32) -> Vec<std::os::windows::io::OwnedHandle> {
    use {std::os::windows::io::FromRawHandle, windows_sys::Win32::Foundation::{DUPLICATE_SAME_ACCESS, DuplicateHandle}};
    let Some(p) = Process::open(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ | PROCESS_DUP_HANDLE) else { return vec![] };
    let Some(to) = settings_at(&p, 0x28) else { return vec![] };
    to.into_iter().filter(|h| *h != 0).filter_map(|h| { let mut own = null_mut(); unsafe { (DuplicateHandle(p.0, h as HANDLE, GetCurrentProcess(), &mut own, 0, 0, DUPLICATE_SAME_ACCESS) != 0).then(|| std::os::windows::io::OwnedHandle::from_raw_handle(own)) } }).collect()
}
/// One of the texts a 64-bit process was started with. "at" is where its start settings keep it: its length, then where it is.
fn setting(pid: u32, at: usize) -> Option<String> {
    let p = Process::open(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ)?;
    let folder = settings_at(&p, at)?;
    let mut text = vec![0u16; (folder[0] & 0xffff) / 2];
    if text.is_empty() || unsafe { ReadProcessMemory(p.0, folder[1] as *const c_void, text.as_mut_ptr().cast(), text.len() * 2, null_mut()) } == 0 { return None }
    Some(String::from_utf16_lossy(&text))
}
fn settings_at(p: &Process, at: usize) -> Option<[usize; 2]> {
    const SETTINGS: usize = 0x20;
    let read = |at: usize, to: &mut [usize]| unsafe { ReadProcessMemory(p.0, at as *const c_void, to.as_mut_ptr().cast(), size_of_val(to), null_mut()) != 0 };
    let (mut basic, mut settings, mut folder) = ([0usize; 6], [0usize; 1], [0usize; 2]);
    unsafe { if NtQueryInformationProcess(p.0, 0, basic.as_mut_ptr().cast(), size_of_val(&basic) as u32, null_mut()) < 0 || basic[1] == 0 { return None } }
    if !read(basic[1] + SETTINGS, &mut settings) || !read(settings[0] + at, &mut folder) { return None }
    Some(folder)
}

/// A port a program listens on.
#[derive(serde::Serialize, Debug)]
pub struct Port { pub port: u16, /** Where to reach it from here. */ pub host: String, /** Other devices can reach it, if the firewall lets them. */ pub open: bool }
/// Locks something so only this person, signed in to Windows, can read it again.
pub fn seal(data: &[u8]) -> Option<Vec<u8>> { crypt(data, true) }
/// Reads what seal() locked. None when it was locked by someone else or is damaged.
pub fn unseal(data: &[u8]) -> Option<Vec<u8>> { crypt(data, false) }
fn crypt(data: &[u8], lock: bool) -> Option<Vec<u8>> {
    use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::{CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData}};
    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
    let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
    let ok = unsafe { if lock { CryptProtectData(&input, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) } else { CryptUnprotectData(&input, null_mut(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) } };
    if ok == 0 || out.pbData.is_null() { return None }
    let got = unsafe { std::slice::from_raw_parts(out.pbData, out.cbData as usize) }.to_vec();
    unsafe { LocalFree(out.pbData.cast()) };
    Some(got)
}
#[test]
fn what_is_sealed_can_only_be_read_by_unsealing() {
    let sealed = seal(b"DATABASE_URL=postgres://secret").unwrap();
    assert!(!sealed.windows(6).any(|w| w == b"secret"), "not readable as it is");
    assert_eq!(unseal(&sealed).unwrap(), b"DATABASE_URL=postgres://secret");
    assert_eq!(unseal(b"not sealed"), None);
}
/// The processor time one process has used in all, in milliseconds.
pub fn cpu_of(pid: u32) -> Option<u64> {
    let h = Process::open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
    unsafe {
        let (mut a, mut b, mut kernel, mut user): (FILETIME, FILETIME, FILETIME, FILETIME) = zeroed();
        let n = |f: FILETIME| (f.dwHighDateTime as u64) << 32 | f.dwLowDateTime as u64;
        (GetProcessTimes(h.0, &mut a, &mut b, &mut kernel, &mut user) != 0).then(|| (n(kernel) + n(user)) / 10_000)
    }
}
/// The ports every process listens on.
pub fn ports() -> HashMap<u32, Vec<Port>> {
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
    use windows_sys::Win32::NetworkManagement::IpHelper::{GetExtendedTcpTable, TCP_TABLE_OWNER_PID_LISTENER};
    let mut out: HashMap<u32, Vec<Port>> = HashMap::new();
    // each row is a number of 32-bit values: state, address, port, far address, far port, process. The newer kind has longer addresses and the state near the end
    for (family, row) in [(2, 6), (23, 14)] {
        let (mut size, mut table) = (0u32, vec![0u32; 0]);
        for _ in 0..5 {
            if unsafe { GetExtendedTcpTable(table.as_mut_ptr().cast(), &mut size, 0, family, TCP_TABLE_OWNER_PID_LISTENER, 0) } == 0 { break }
            size += 1024;
            table = vec![0; size as usize / 4 + 1];
            size = table.len() as u32 * 4;
        }
        let Some((&count, rows)) = table.split_first() else { continue };
        for r in rows.chunks_exact(row).take(count as usize) {
            let (ip, port) = if row == 6 { (IpAddr::V4(Ipv4Addr::from(r[1].to_ne_bytes())), r[2]) } else { (IpAddr::V6(Ipv6Addr::from(<[u8; 16]>::try_from(r[..4].iter().flat_map(|n| n.to_ne_bytes()).collect::<Vec<_>>()).unwrap())), r[5]) };
            let port = u16::from_be_bytes([port.to_ne_bytes()[0], port.to_ne_bytes()[1]]);
            let host = if ip.is_unspecified() { "localhost".into() } else { ip.to_string() };
            out.entry(r[row - 1]).or_default().push(Port { port, host, open: !ip.is_loopback() });
        }
    }
    out
}

/// How many connections come in to each process now, to a port it listens on: something uses it. What it connects to elsewhere, such as a database, does not count.
pub fn connections() -> HashMap<u32, usize> {
    use windows_sys::Win32::NetworkManagement::IpHelper::{GetExtendedTcpTable, TCP_TABLE_OWNER_PID_ALL};
    const LISTEN: u32 = 2;
    const ESTABLISHED: u32 = 5;
    let mut out: HashMap<u32, usize> = HashMap::new();
    // rows as in ports(), with every state: the state comes first for the older kind and near the end for the newer, and so does the port here
    for (family, row, state, port) in [(2, 6, 0, 2), (23, 14, 12, 5)] {
        let (mut size, mut table) = (0u32, vec![0u32; 0]);
        for _ in 0..5 {
            if unsafe { GetExtendedTcpTable(table.as_mut_ptr().cast(), &mut size, 0, family, TCP_TABLE_OWNER_PID_ALL, 0) } == 0 { break }
            size += 4096;
            table = vec![0; size as usize / 4 + 1];
            size = table.len() as u32 * 4;
        }
        let Some((&count, rows)) = table.split_first() else { continue };
        let rows: Vec<&[u32]> = rows.chunks_exact(row).take(count as usize).collect();
        let listens: std::collections::HashSet<(u32, u32)> = rows.iter().filter(|r| r[state] == LISTEN).map(|r| (r[row - 1], r[port])).collect();
        for r in rows.iter().filter(|r| r[state] == ESTABLISHED && listens.contains(&(r[row - 1], r[port]))) { *out.entry(r[row - 1]).or_default() += 1 }
    }
    out
}
#[test]
fn connections_are_counted_per_process() {
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let _client = std::net::TcpStream::connect(server.local_addr().unwrap()).unwrap();
    let _accepted = server.accept().unwrap();
    assert_eq!(connections().get(&std::process::id()).copied(), Some(1), "what comes in to a port it listens on counts; what it connects to elsewhere does not");
}

/// The build number of Windows, which the terminal display wants to know.
pub fn build() -> u32 {
    winreg::RegKey::predef(winreg::enums::HKEY_LOCAL_MACHINE).open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion").and_then(|k| k.get_value::<String, _>("CurrentBuildNumber")).ok().and_then(|v| v.parse().ok()).unwrap_or(22631)
}
