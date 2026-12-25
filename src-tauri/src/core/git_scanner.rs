use crate::AppError;
use crate::models::sync::ScanResult;

const ALLOWED_ARGS: &[&[&str]] = &[
    &["status", "--short"],
    &["status", "--porcelain"],
    &["status", "--porcelain", "-uall"],
    &["-c", "core.quotePath=false", "status", "--porcelain", "-uall"],
    &["diff", "--stat"],
    &["diff"],
    &["log", "-5", "--oneline"],
    &["rev-parse", "--show-toplevel"],
    &["rev-parse", "HEAD"],
    &["branch", "--show-current"],
];

const MAX_DIFF_BYTES: usize = 512 * 1024;

fn is_allowed(args: &[&str]) -> bool {
    ALLOWED_ARGS.iter().any(|allowed| *allowed == args)
}

#[cfg(test)]
thread_local! {
    /// 本執行緒經 `run_git` 啟動的 Git 次數
    pub(crate) static GIT_RUNS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

fn run_git(project_path: &str, args: &[&str]) -> Result<String, AppError> {
    if !is_allowed(args) {
        return Err(AppError::CommandNotAllowed(format!("git {}", args.join(" "))));
    }
    #[cfg(test)]
    GIT_RUNS.with(|n| n.set(n.get() + 1));
    let output = crate::utils::proc::command("git")
        .args(args)
        .current_dir(project_path)
        .output()
        .map_err(|e| AppError::Git(e.to_string()))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
        return Err(AppError::Git(stderr));
    }

    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

pub fn scan(project_id: &str, project_path: &str) -> Result<ScanResult, AppError> {
    let branch = run_git(project_path, &["branch", "--show-current"])
        .unwrap_or_default()
        .trim()
        .to_string();

    let status_short = run_git(project_path, &["status", "--short"])
        .unwrap_or_default();

    let diff_stat = run_git(project_path, &["diff", "--stat"])
        .unwrap_or_default();

    let diff_text = cap_diff(run_git(project_path, &["diff"]).unwrap_or_default());

    let recent_log = run_git(project_path, &["log", "-5", "--oneline"])
        .unwrap_or_default();

    let changed_files = parse_changed_files(&diff_stat);

    Ok(ScanResult {
        project_id: project_id.to_string(),
        branch,
        status_short,
        diff_stat,
        diff_text,
        recent_log,
        changed_files,
    })
}

/// 超過上限時只留不超限的最長完整字元前綴，並附總位元組數；未超限原樣傳回
fn cap_diff(raw: String) -> String {
    if raw.len() <= MAX_DIFF_BYTES {
        return raw;
    }
    let mut cut = MAX_DIFF_BYTES;
    while !raw.is_char_boundary(cut) {
        cut -= 1;
    }
    format!("{}\n\n... output truncated ({} bytes total)", &raw[..cut], raw.len())
}

fn parse_changed_files(diff_stat: &str) -> Vec<String> {
    diff_stat
        .lines()
        .filter_map(|line| {
            let trimmed = line.trim();
            if trimmed.contains('|') {
                Some(trimmed.split('|').next()?.trim().to_string())
            } else {
                None
            }
        })
        .collect()
}

// ── 差異匯出用：唯讀查詢 ───────────────────────────────────

/// `git status --porcelain` 原始輸出（供解析異動檔清單）
pub fn status_porcelain(project_path: &str) -> Result<String, AppError> {
    // -uall：展開未追蹤目錄內的實際檔案，避免整個資料夾被折疊成單一目錄項（如 `uploads/`）
    // core.quotePath=false：非 ASCII 檔名（中文）直接輸出 UTF-8，不做八進位轉義，避免後續讀檔失敗
    run_git(project_path, &["-c", "core.quotePath=false", "status", "--porcelain", "-uall"])
}

/// 取得 HEAD 的完整 SHA；若無任何 commit 則回傳 None
pub fn head_sha(project_path: &str) -> Option<String> {
    run_git(project_path, &["rev-parse", "HEAD"])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// 驗證相對路徑安全（防跳脫、旗標注入、絕對路徑）
pub fn validate_rel_path(p: &str) -> Result<(), AppError> {
    let unsafe_path = p.is_empty()
        || p.starts_with('-')          // 旗標注入
        || p.starts_with('/')          // 絕對路徑
        || p.starts_with('\\')
        || p.contains(':')             // 磁碟機代號 C:\ 等
        || p.split(['/', '\\']).any(|c| c == ".."); // 目錄跳脫
    if unsafe_path {
        return Err(AppError::CommandNotAllowed(format!("不安全的路徑：{}", p)));
    }
    Ok(())
}

/// 對單一（已驗證的）相對路徑取 `git diff HEAD -- <path>`。
/// 僅建構 `diff HEAD --` + 經驗證的路徑，維持唯讀、不動 index。
pub fn diff_one(project_path: &str, rel_path: &str) -> Result<String, AppError> {
    validate_rel_path(rel_path)?;
    // core.quotePath=false：中文檔名的 diff 表頭也輸出真實 UTF-8
    let args = ["-c", "core.quotePath=false", "diff", "HEAD", "--", rel_path];
    let output = crate::utils::proc::command("git")
        .args(args)
        .current_dir(project_path)
        .output()
        .map_err(|e| AppError::Git(e.to_string()))?;
    // 注意：diff 在「有差異」時 exit code 仍為 0；僅在真正錯誤才非 0。
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
        return Err(AppError::Git(stderr));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_validate_rel_path() {
        assert!(validate_rel_path("src/stores/reader.ts").is_ok());
        assert!(validate_rel_path("../etc/passwd").is_err());   // 跳脫
        assert!(validate_rel_path("/etc/passwd").is_err());     // 絕對
        assert!(validate_rel_path("C:\\Windows").is_err());     // 磁碟機
        assert!(validate_rel_path("--output=x").is_err());      // 旗標注入
        assert!(validate_rel_path("a/../../b").is_err());       // 中段跳脫
    }

    #[test]
    fn test_cap_diff_keeps_longest_complete_prefix() {
        // 未超限：逐字不變
        for s in [String::new(), "a".repeat(MAX_DIFF_BYTES - 1), "a".repeat(MAX_DIFF_BYTES), format!("{}中", "a".repeat(MAX_DIFF_BYTES - 3))] {
            assert!(cap_diff(s.clone()) == s, "{} bytes 應原樣傳回", s.len());
        }
        // 超限：字元前有 kept 個位元組，字元跨越或緊接上限時整個捨去，剛好放得下則保留
        for c in ["a", "é", "中", "😀"] {
            for inside in 0..=c.len() {
                let kept = MAX_DIFF_BYTES - inside;
                let raw = format!("{}{c}尾", "a".repeat(kept));
                let prefix = if inside == c.len() { kept + inside } else { kept };
                let expected = format!("{}\n\n... output truncated ({} bytes total)", &raw[..prefix], raw.len());
                assert!(cap_diff(raw) == expected, "{c} 有 {inside} 個位元組在上限內");
            }
        }
    }

    #[test]
    fn test_allowlist_permits_porcelain_and_head() {
        assert!(is_allowed(&["status", "--porcelain"]));
        assert!(is_allowed(&["rev-parse", "HEAD"]));
    }

    #[test]
    fn test_allowlist_rejects_commit() {
        assert!(!is_allowed(&["commit", "-m", "test"]));
    }

    #[test]
    fn test_allowlist_rejects_push() {
        assert!(!is_allowed(&["push", "origin", "main"]));
    }

    #[test]
    fn test_allowlist_rejects_reset() {
        assert!(!is_allowed(&["reset", "--hard"]));
    }

    #[test]
    fn test_allowlist_rejects_clean() {
        assert!(!is_allowed(&["clean", "-fd"]));
    }

    #[test]
    fn test_allowlist_permits_status() {
        assert!(is_allowed(&["status", "--short"]));
    }

    #[test]
    fn test_allowlist_permits_diff() {
        assert!(is_allowed(&["diff"]));
    }

    #[test]
    fn test_allowlist_permits_log() {
        assert!(is_allowed(&["log", "-5", "--oneline"]));
    }
}
