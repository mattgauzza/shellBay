use std::{fs, path::{Path, PathBuf}};

/// The repository a folder is in, or the folder itself, as a name and a path. Worktrees count as their main repository.
pub fn project_of(cwd: &Path) -> (String, String) {
    let named = |root: &Path| { let full = root.display().to_string(); (root.file_name().map_or_else(|| full.clone(), |n| n.to_string_lossy().into_owned()), full) };
    for dir in cwd.ancestors() {
        let git = dir.join(".git");
        let Ok(m) = fs::metadata(&git) else { continue };
        if m.is_dir() { return named(dir) }
        let main = fs::read_to_string(&git).ok().and_then(|t| t.lines().find_map(|l| l.strip_prefix("gitdir:").map(|p| p.trim().to_owned()))).and_then(|to| {
            let full = std::path::absolute(dir.join(to)).ok()?;
            let trees = full.parent()?; // <main>\.git\worktrees\<name>
            (trees.file_name()? == "worktrees" && trees.parent()?.file_name()? == ".git").then(|| trees.parent()?.parent().map(PathBuf::from)).flatten()
        });
        return named(main.as_deref().unwrap_or(dir));
    }
    named(cwd)
}
