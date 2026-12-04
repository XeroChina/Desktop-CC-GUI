//! ccgui-launcher: portable-mode entry point.
//!
//! This binary sits at the portable package root (renamed to `ccgui-next.exe`
//! at packaging time). It detects the `portable` flag, manages the
//! `portable-data.json` pointer file under `Program/`, then spawns the real
//! application binary from `Program/` with all arguments forwarded.

use std::path::{Path, PathBuf};

fn launcher_root() -> Result<PathBuf, String> {
    std::env::current_exe()
        .map_err(|error| format!("resolve current executable: {error}"))?
        .parent()
        .map(PathBuf::from)
        .ok_or_else(|| "current executable has no parent directory".to_string())
}

fn program_exe_path(root: &Path) -> PathBuf {
    let name = if cfg!(windows) { "ccgui-next.exe" } else { "ccgui-next" };
    root.join("Program").join(name)
}

fn data_dir(root: &Path) -> PathBuf {
    root.join("Data")
}

fn portable_flag(root: &Path) -> PathBuf {
    root.join("portable")
}

fn pointer_file(root: &Path) -> PathBuf {
    let exe = program_exe_path(root);
    exe.parent()
        .map(|p| p.join("portable-data.json"))
        .unwrap_or_else(|| root.join("portable-data.json"))
}

fn is_under(path: &Path, ancestor: &Path) -> bool {
    path.starts_with(ancestor)
}

fn ensure_portable_pointer(root: &Path, home: &Path) -> Result<(), String> {
    let data = data_dir(root);
    std::fs::create_dir_all(&data).map_err(|error| {
        format!("create Data directory {}: {error}", data.display())
    })?;
    let canonical = dunce::canonicalize(&data)
        .map_err(|error| format!("resolve Data directory {}: {error}", data.display()))?;
    if is_under(&canonical, home) {
        return Err(format!(
            "portable Data directory {} is under home {}; place the portable package outside the home directory",
            canonical.display(),
            home.display()
        ));
    }
    let pointer = pointer_file(root);
    if let Some(parent) = pointer.parent() {
        std::fs::create_dir_all(parent).map_err(|error| {
            format!("create pointer parent directory {}: {error}", parent.display())
        })?;
    }
    // Skip rewrite when an existing pointer already points at the same home.
    if let Ok(text) = std::fs::read_to_string(&pointer) {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
            if value.get("appHome").and_then(|v| v.as_str()) == Some(canonical.to_string_lossy().as_ref()) {
                return Ok(());
            }
        }
    }
    let payload = serde_json::json!({
        "appHome": canonical.to_string_lossy(),
        "managedBy": "ccgui-launcher",
    });
    std::fs::write(&pointer, serde_json::to_string(&payload).unwrap())
        .map_err(|error| format!("write pointer file {}: {error}", pointer.display()))?;
    Ok(())
}

fn clear_managed_pointer(root: &Path) -> Result<(), String> {
    let pointer = pointer_file(root);
    if !pointer.exists() {
        return Ok(());
    }
    let text = std::fs::read_to_string(&pointer)
        .map_err(|error| format!("read pointer file {}: {error}", pointer.display()))?;
    let value: serde_json::Value = serde_json::from_str(&text)
        .map_err(|error| format!("parse pointer file {}: {error}", pointer.display()))?;
    if value.get("managedBy").and_then(|v| v.as_str()) == Some("ccgui-launcher") {
        std::fs::remove_file(&pointer)
            .map_err(|error| format!("remove pointer file {}: {error}", pointer.display()))?;
    }
    Ok(())
}

fn launch_program(program: &Path, args: &[String]) -> Result<(), String> {
    if !program.exists() {
        return Err(format!("program not found: {}", program.display()));
    }
    std::process::Command::new(program)
        .args(args)
        .spawn()
        .map_err(|error| format!("spawn {}: {error}", program.display()))?;
    Ok(())
}

fn main() {
    if let Err(error) = run() {
        eprintln!("[launcher] {error}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let root = launcher_root()?;
    let flag = portable_flag(&root);
    let home = dirs::home_dir().unwrap_or_else(|| root.clone());
    if flag.exists() {
        ensure_portable_pointer(&root, &home)?;
    } else {
        clear_managed_pointer(&root)?;
    }
    let program = program_exe_path(&root);
    let args: Vec<String> = std::env::args().skip(1).collect();
    launch_program(&program, &args)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch_root(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ccgui-launcher-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_portable_refuses_data_under_home() {
        let home = scratch_root("home");
        let root = home.join("ccgui-portable"); // root 在 home 内
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(root.join("Program")).unwrap();
        let err = ensure_portable_pointer(&root, &home).unwrap_err();
        assert!(err.contains("home"), "error should mention home: {err}");
        assert!(!pointer_file(&root).exists(), "no pointer should be written");
    }

    #[test]
    fn test_portable_writes_pointer_with_managed_by() {
        let home = scratch_root("home");
        let root = scratch_root("root");
        let result = ensure_portable_pointer(&root, &home);
        assert!(result.is_ok(), "{result:?}");
        let text = std::fs::read_to_string(pointer_file(&root)).unwrap();
        let v: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["managedBy"], "ccgui-launcher");
        let app_home = v["appHome"].as_str().unwrap();
        assert_eq!(app_home, dunce::canonicalize(data_dir(&root)).unwrap().to_string_lossy());
    }

    #[test]
    fn test_portable_errors_when_data_dir_unwritable() {
        let home = scratch_root("home");
        let root = scratch_root("root");
        std::fs::create_dir_all(root.join("Program")).unwrap();
        // "Data" 被一个文件占用，create_dir_all(Data) 会失败
        std::fs::write(data_dir(&root), "blocker").unwrap();
        let err = ensure_portable_pointer(&root, &home).unwrap_err();
        assert!(err.contains("Data") || err.contains("create"), "error should mention data dir: {err}");
    }

    #[test]
    fn test_non_portable_removes_managed_pointer() {
        let root = scratch_root("root");
        std::fs::create_dir_all(root.join("Program")).unwrap();
        std::fs::write(pointer_file(&root), r#"{"appHome":"C:\\somewhere","managedBy":"ccgui-launcher"}"#).unwrap();
        clear_managed_pointer(&root).unwrap();
        assert!(!pointer_file(&root).exists(), "managed pointer must be removed");
    }

    #[test]
    fn test_non_portable_keeps_unmanaged_pointer() {
        let root = scratch_root("root");
        std::fs::create_dir_all(root.join("Program")).unwrap();
        std::fs::write(pointer_file(&root), r#"{"appHome":"C:\\somewhere"}"#).unwrap();
        clear_managed_pointer(&root).unwrap();
        assert!(pointer_file(&root).exists(), "unmanaged pointer must be kept");
    }

    #[test]
    fn test_non_portable_noop_when_no_pointer() {
        let root = scratch_root("root");
        clear_managed_pointer(&root).unwrap();
        assert!(!pointer_file(&root).exists());
    }

    #[test]
    fn test_launch_errors_when_program_missing() {
        let root = scratch_root("root");
        let missing = root.join("Program").join("ccgui-next.exe");
        let err = launch_program(&missing, &[]).unwrap_err();
        assert!(err.contains("not found"), "error should mention missing: {err}");
    }
}
