// 프로세스 트리 조회 — 터미널(PTY)에서 지금 어떤 프로그램이 도는지(에이전트 감지) 알아낼 때 쓴다.

use std::collections::{HashMap, HashSet};

/// 여러 PTY의 자손을 찾을 때 같은 프로세스 목록과 부모별 색인을 공유한다.
pub(crate) struct ProcessTree {
    children: HashMap<u32, Vec<(u32, String)>>,
}

impl ProcessTree {
    pub(crate) fn capture() -> Result<Self, String> {
        snapshot().map(Self::from_rows)
    }

    fn from_rows(rows: Vec<(u32, u32, String)>) -> Self {
        let mut children = HashMap::<_, Vec<_>>::new();
        for (pid, parent, name) in rows {
            children.entry(parent).or_default().push((pid, name));
        }
        Self { children }
    }

    /// 셸 자신은 빼고 PID 재사용으로 인한 순환은 한 번만 방문한다.
    pub(crate) fn descendants(&self, root: u32) -> Vec<String> {
        let mut names = Vec::new();
        let mut seen = HashSet::from([root]);
        let mut queue = vec![root];
        while let Some(parent) = queue.pop() {
            if let Some(children) = self.children.get(&parent) {
                for (pid, name) in children {
                    if seen.insert(*pid) {
                        names.push(name.clone());
                        queue.push(*pid);
                    }
                }
            }
        }
        names
    }
}

#[cfg(windows)]
pub(crate) fn snapshot() -> Result<Vec<(u32, u32, String)>, String> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    let mut out = Vec::new();
    // SAFETY: 스냅숏 핸들은 이 함수 안에서만 쓰고 닫는다. entry 는 dwSize 를 채운 뒤 넘긴다.
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return Err(format!(
                "CreateToolhelp32Snapshot: {}",
                std::io::Error::last_os_error()
            ));
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snap, &mut entry) != 0;
        if !more {
            let e = std::io::Error::last_os_error();
            CloseHandle(snap);
            return Err(format!("Process32FirstW: {e}"));
        }
        while more {
            let len = entry
                .szExeFile
                .iter()
                .position(|c| *c == 0)
                .unwrap_or(entry.szExeFile.len());
            out.push((
                entry.th32ProcessID,
                entry.th32ParentProcessID,
                String::from_utf16_lossy(&entry.szExeFile[..len]),
            ));
            more = Process32NextW(snap, &mut entry) != 0;
        }
        CloseHandle(snap);
    }
    Ok(out)
}

#[cfg(not(windows))]
pub(crate) fn snapshot() -> Result<Vec<(u32, u32, String)>, String> {
    let out = std::process::Command::new("ps")
        .args(["-A", "-o", "pid=,ppid=,comm="])
        .output()
        .map_err(|e| format!("ps: {e}"))?;
    if !out.status.success() {
        return Err(format!("ps: {}", out.status));
    }
    Ok(parse_ps(&String::from_utf8_lossy(&out.stdout)))
}

/// `ps -A -o pid=,ppid=,comm=` 출력 → (pid, ppid, 이름). comm 은 경로일 수 있어 마지막 조각만 쓴다
#[cfg_attr(windows, allow(dead_code))]
pub(crate) fn parse_ps(text: &str) -> Vec<(u32, u32, String)> {
    text.lines()
        .filter_map(|line| {
            let mut it = line.split_whitespace();
            let pid = it.next()?.parse().ok()?;
            let ppid = it.next()?.parse().ok()?;
            let comm = it.collect::<Vec<_>>().join(" ");
            let name = comm.rsplit('/').next().unwrap_or(&comm).to_string();
            (!name.is_empty()).then_some((pid, ppid, name))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(pid: u32, ppid: u32, name: &str) -> (u32, u32, String) {
        (pid, ppid, name.to_string())
    }

    #[test]
    fn descendants_walks_the_tree_and_skips_root_and_others() {
        let procs = vec![
            p(10, 1, "powershell.exe"),
            p(11, 10, "node.exe"),
            p(12, 11, "codex.exe"),
            p(13, 10, "conhost.exe"),
            p(20, 1, "explorer.exe"),
            p(21, 20, "claude.exe"),
        ];
        let tree = ProcessTree::from_rows(procs);
        let mut names = tree.descendants(10);
        names.sort();
        assert_eq!(names, ["codex.exe", "conhost.exe", "node.exe"]);
        assert_eq!(tree.descendants(20), ["claude.exe"]);
        assert_eq!(tree.descendants(11), ["codex.exe"]);
        assert!(tree.descendants(999).is_empty());
    }

    #[test]
    fn descendants_survives_parent_cycles() {
        // pid 재사용으로 서로를 부모로 가리키는 경우에도 끝난다
        let procs = vec![p(10, 11, "a"), p(11, 10, "b")];
        assert_eq!(ProcessTree::from_rows(procs).descendants(10), ["b"]);
    }

    #[test]
    fn parse_ps_reads_pid_ppid_and_basename() {
        let out = "  101     1 /usr/bin/zsh\n  202   101 claude\n  303   101 /opt/My App/bin/tool x\nbad line\n";
        assert_eq!(
            parse_ps(out),
            [
                p(101, 1, "zsh"),
                p(202, 101, "claude"),
                p(303, 101, "tool x")
            ]
        );
    }

    #[test]
    fn snapshot_contains_this_process() {
        let me = std::process::id();
        assert!(snapshot().unwrap().iter().any(|(pid, _, _)| *pid == me));
    }

    #[test]
    fn descendant_names_reads_the_tree_of_a_live_process() {
        // Why: 테스트 프로세스에는 자손이 없을 수 있다 — 목록이 아니라 조회 성공(Ok)만 본다
        assert!(ProcessTree::capture().is_ok());
    }
}
