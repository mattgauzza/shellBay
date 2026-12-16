//! Questions for Windows about processes.
use std::{collections::HashMap, mem::zeroed};
use windows_sys::Win32::{Foundation::{CloseHandle, FILETIME, HANDLE, INVALID_HANDLE_VALUE}, System::{Diagnostics::ToolHelp::*, ProcessStatus::*, Threading::*}};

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

/// Ends one process, if it is the one that began at that time, and waits a moment for it to be gone.
pub fn end(pid: u32, began: u64) -> bool {
    let Some(p) = Process::open(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | PROCESS_SYNCHRONIZE) else { return false };
    p.began() == Some(began) && unsafe { TerminateProcess(p.0, 1) != 0 && WaitForSingleObject(p.0, 3000) == 0 }
}

/// A process and everything it started that is still connected to it, with when each began.
fn tree(pid: u32) -> Vec<(u32, u64)> {
    let Some(began) = started(pid) else { return vec![] };
    let mut under: HashMap<u32, Vec<u32>> = HashMap::new();
    unsafe {
        let all = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if all != INVALID_HANDLE_VALUE {
            let mut e: PROCESSENTRY32W = zeroed();
            e.dwSize = size_of::<PROCESSENTRY32W>() as u32;
            let mut more = Process32FirstW(all, &mut e);
            while more != 0 { under.entry(e.th32ParentProcessID).or_default().push(e.th32ProcessID); more = Process32NextW(all, &mut e) }
            CloseHandle(all);
        }
    }
    let (mut tree, mut at) = (vec![(pid, began)], 0);
    while at < tree.len() {
        let (parent, born) = tree[at];
        // a process number can be reused, so something older than its "parent" is not its child
        for &c in under.get(&parent).into_iter().flatten() { if let Some(b) = started(c) && b >= born && !tree.iter().any(|t| t.0 == c) { tree.push((c, b)) } }
        at += 1;
    }
    tree
}
pub fn end_tree(pid: u32) { for (p, b) in tree(pid) { end(p, b); } }

/// What a process and everything it started use. Processor time is in milliseconds, all cores together.
#[derive(serde::Serialize)]
pub struct Load { cpu: u64, memory: u64, processes: usize, cores: usize }
pub fn load(pid: u32) -> Option<Load> {
    let all = tree(pid);
    let (mut cpu, mut memory) = (0, 0);
    for (p, _) in &all {
        let Some(h) = Process::open(*p, PROCESS_QUERY_LIMITED_INFORMATION) else { continue };
        unsafe {
            let (mut a, mut b, mut kernel, mut user): (FILETIME, FILETIME, FILETIME, FILETIME) = zeroed();
            let n = |f: FILETIME| (f.dwHighDateTime as u64) << 32 | f.dwLowDateTime as u64;
            if GetProcessTimes(h.0, &mut a, &mut b, &mut kernel, &mut user) != 0 { cpu += (n(kernel) + n(user)) / 10_000 }
            let mut m: PROCESS_MEMORY_COUNTERS_EX = zeroed();
            if K32GetProcessMemoryInfo(h.0, (&raw mut m).cast(), size_of_val(&m) as u32) != 0 { memory += m.PrivateUsage as u64 }
        }
    }
    (!all.is_empty()).then(|| Load { cpu, memory, processes: all.len(), cores: std::thread::available_parallelism().map_or(1, |n| n.get()) })
}

/// The build number of Windows, which the terminal display wants to know.
pub fn build() -> u32 {
    winreg::RegKey::predef(winreg::enums::HKEY_LOCAL_MACHINE).open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion").and_then(|k| k.get_value::<String, _>("CurrentBuildNumber")).ok().and_then(|v| v.parse().ok()).unwrap_or(22631)
}
