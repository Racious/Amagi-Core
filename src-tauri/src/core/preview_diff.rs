//! 同步預覽的逐行差異：把原始預覽轉成前端可直接顯示的標記行。
//!
//! 先略過相同的頭尾，再排除只出現在單側的行（必為刪除或新增），剩餘部分以
//! Myers 線性空間演算法求最短編輯路徑，不建立 m×n 矩陣。

use std::collections::{HashMap, HashSet};

use crate::models::sync::{FileDiffPreview, SyncDiffPreview};

/// 只保留會變動的檔案（新檔即使空白也保留），並算出逐行差異。
pub fn changed_previews(previews: Vec<FileDiffPreview>) -> Vec<SyncDiffPreview> {
    previews
        .into_iter()
        .filter_map(|p| {
            let current = if p.is_new_file { String::new() } else { normalize(p.current_content.as_deref().unwrap_or("")) };
            let new = normalize(&p.new_content);
            (p.is_new_file || current != new).then(|| SyncDiffPreview {
                file_path: p.file_path,
                is_new_file: p.is_new_file,
                lines: diff_lines(&current, &new),
            })
        })
        .collect()
}

/// 換行統一為 LF 並去除尾端換行：磁碟常為 CRLF、app 產生 LF，不處理會整檔誤判為差異。
fn normalize(s: &str) -> String {
    let s = s.replace("\r\n", "\n").replace('\r', "\n");
    s.trim_end_matches('\n').to_string()
}

/// 空內容為 0 行，不是 1 個空行。
fn to_lines(s: &str) -> Vec<&str> {
    if s.is_empty() { Vec::new() } else { s.split('\n').collect() }
}

/// 比對已正規化的內容；每行首字元為標記：`+` 新增、`-` 刪除、空白為未變。
fn diff_lines(current: &str, new: &str) -> Vec<String> {
    let (cur, new) = (to_lines(current), to_lines(new));
    let mut ids = HashMap::new();
    let mut intern = |lines: &[&str]| -> Vec<usize> {
        // 以編號代替字串比較
        lines.iter().map(|l| { let next = ids.len(); *ids.entry(l.to_string()).or_insert(next) }).collect()
    };
    let (a, b) = (intern(&cur), intern(&new));
    let (keep_a, keep_b) = common_lines(&a, &b);

    let mark = |tag: char, line: &str| { let mut s = String::with_capacity(line.len() + 1); s.push(tag); s.push_str(line); s };
    let mut out = Vec::with_capacity(cur.len().max(new.len()));
    let (mut i, mut j) = (0, 0);
    while i < cur.len() || j < new.len() {
        if i < cur.len() && !keep_a[i] { out.push(mark('-', cur[i])); i += 1; }
        else if j < new.len() && !keep_b[j] { out.push(mark('+', new[j])); j += 1; }
        else { out.push(mark(' ', cur[i])); i += 1; j += 1; }
    }
    out
}

/// 標出最長共同子序列在兩側的位置；兩側標記數相同且依序對應。
fn common_lines(a: &[usize], b: &[usize]) -> (Vec<bool>, Vec<bool>) {
    let mut keep_a = vec![false; a.len()];
    let mut keep_b = vec![false; b.len()];
    let prefix = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let suffix = a[prefix..].iter().rev().zip(b[prefix..].iter().rev()).take_while(|(x, y)| x == y).count();
    let (end_a, end_b) = (a.len() - suffix, b.len() - suffix);
    keep_a[..prefix].fill(true);
    keep_b[..prefix].fill(true);
    keep_a[end_a..].fill(true);
    keep_b[end_b..].fill(true);

    // 只在單側出現的行不可能屬於共同子序列，先排除可大幅縮小全異檔案的計算量
    let in_a: HashSet<usize> = a[prefix..end_a].iter().copied().collect();
    let in_b: HashSet<usize> = b[prefix..end_b].iter().copied().collect();
    let pos_a: Vec<usize> = (prefix..end_a).filter(|&i| in_b.contains(&a[i])).collect();
    let pos_b: Vec<usize> = (prefix..end_b).filter(|&j| in_a.contains(&b[j])).collect();
    let sub_a: Vec<usize> = pos_a.iter().map(|&i| a[i]).collect();
    let sub_b: Vec<usize> = pos_b.iter().map(|&j| b[j]).collect();

    let mut myers = Myers::new(sub_a.len() + sub_b.len());
    myers.solve(&sub_a, 0, &sub_b, 0);
    for (i, j) in myers.pairs {
        keep_a[pos_a[i]] = true;
        keep_b[pos_b[j]] = true;
    }
    (keep_a, keep_b)
}

/// Myers O(ND) 的線性空間版：從兩端同時搜尋中點，再分治。
struct Myers {
    forward: Vec<usize>,
    backward: Vec<usize>,
    offset: isize,
    pairs: Vec<(usize, usize)>,
}

impl Myers {
    fn new(total: usize) -> Self {
        let half = total / 2 + 2;
        Self { forward: vec![0; half * 2 + 1], backward: vec![0; half * 2 + 1], offset: half as isize, pairs: Vec::new() }
    }

    fn solve(&mut self, a: &[usize], base_a: usize, b: &[usize], base_b: usize) {
        let prefix = a.iter().zip(b).take_while(|(x, y)| x == y).count();
        self.pairs.extend((0..prefix).map(|i| (base_a + i, base_b + i)));
        let (a, b, base_a, base_b) = (&a[prefix..], &b[prefix..], base_a + prefix, base_b + prefix);
        let suffix = a.iter().rev().zip(b.iter().rev()).take_while(|(x, y)| x == y).count();
        self.pairs.extend((1..=suffix).map(|i| (base_a + a.len() - i, base_b + b.len() - i)));
        let (a, b) = (&a[..a.len() - suffix], &b[..b.len() - suffix]);
        if a.is_empty() || b.is_empty() {
            return;
        }
        let (x, y) = self.split(a, b);
        self.solve(&a[..x], base_a, &b[..y], base_b);
        self.solve(&a[x..], base_a + x, &b[y..], base_b + y);
    }

    /// 找出最短編輯路徑必經的一點。a、b 皆非空，且頭尾皆不相同。
    fn split(&mut self, a: &[usize], b: &[usize]) -> (usize, usize) {
        let (n, m) = (a.len(), b.len());
        let delta = n as isize - m as isize;
        let odd = delta % 2 != 0;
        let at = |k: isize| (k + self.offset) as usize;
        let (vf, vb) = (&mut self.forward, &mut self.backward);
        vf[at(1)] = 0;
        vb[at(1)] = 0;
        for d in 0..=((n + m + 1) / 2) as isize {
            for k in (-d..=d).step_by(2) {
                let x0 = step(vf, at(k), k, d);
                let y0 = (x0 as isize - k) as usize;
                // 起點可能越出矩形，此時不再延伸；越界的路徑不會通過下方的相遇判定
                let run = if x0 < n && y0 < m { a[x0..].iter().zip(&b[y0..]).take_while(|(p, q)| p == q).count() } else { 0 };
                vf[at(k)] = x0 + run;
                if odd && (k - delta).abs() < d && x0 + run + vb[at(delta - k)] >= n {
                    return (x0, y0);
                }
            }
            for k in (-d..=d).step_by(2) {
                let x0 = step(vb, at(k), k, d);
                let y0 = (x0 as isize - k) as usize;
                let run = if x0 < n && y0 < m { a[..n - x0].iter().rev().zip(b[..m - y0].iter().rev()).take_while(|(p, q)| p == q).count() } else { 0 };
                let (x, y) = (x0 + run, y0 + run);
                vb[at(k)] = x;
                if !odd && (k - delta).abs() <= d && x + vf[at(delta - k)] >= n {
                    return (n - x, m - y);
                }
            }
        }
        unreachable!("兩端搜尋必在 (n+m)/2 步內相遇")
    }
}

/// 對角線 k 第 d 步的起點：取相鄰對角線中走得較遠者。
fn step(v: &[usize], at: usize, k: isize, d: isize) -> usize {
    if k == -d || (k != d && v[at - 1] < v[at + 1]) { v[at + 1] } else { v[at - 1] + 1 }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn diff(current: &str, new: &str) -> Vec<String> {
        diff_lines(&normalize(current), &normalize(new))
    }

    /// 改版前的前端 LCS，作為長度與可重建性的獨立對照
    pub(crate) fn legacy_common(a: &[&str], b: &[&str]) -> usize {
        let mut dp = vec![vec![0; b.len() + 1]; a.len() + 1];
        for i in (0..a.len()).rev() {
            for j in (0..b.len()).rev() {
                dp[i][j] = if a[i] == b[j] { dp[i + 1][j + 1] + 1 } else { dp[i + 1][j].max(dp[i][j + 1]) };
            }
        }
        dp[0][0]
    }

    /// 可重建兩側，且未變行數等於 LCS 長度（即編輯路徑最短）
    fn check(a: &[&str], b: &[&str]) {
        let out = diff_lines(&a.join("\n"), &b.join("\n"));
        let side = |skip: char| out.iter().filter(|l| !l.starts_with(skip)).map(|l| &l[1..]).collect::<Vec<_>>();
        assert_eq!(side('+'), a, "重建原內容 {a:?} -> {b:?}");
        assert_eq!(side('-'), b, "重建新內容 {a:?} -> {b:?}");
        let same = out.iter().filter(|l| l.starts_with(' ')).count();
        assert_eq!(same, legacy_common(a, b), "非最短 {a:?} -> {b:?}");
    }

    #[test]
    fn matches_legacy_lcs_exhaustively_on_short_inputs() {
        let all: Vec<Vec<&str>> = (0..=5u32)
            .flat_map(|len| (0..3u32.pow(len)).map(move |mut n| {
                (0..len).map(|_| { let c = ["甲", "乙", "丙"][(n % 3) as usize]; n /= 3; c }).collect()
            }))
            .collect();
        for a in &all {
            for b in &all {
                check(a, b);
            }
        }
    }

    #[test]
    fn matches_legacy_lcs_on_random_inputs() {
        // 固定種子的線性同餘亂數，失敗可重現
        let mut seed = 20261225u64;
        let mut rand = |n: u64| { seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); (seed >> 33) % n };
        for round in 0..400 {
            let alphabet: Vec<String> = (0..[2, 4, 20, 200][round % 4]).map(|i| if i == 0 { String::new() } else { format!("行{i}") }).collect();
            let mut gen = |len: u64| (0..rand(len)).map(|_| alphabet[rand(alphabet.len() as u64) as usize].as_str()).collect::<Vec<_>>();
            let (mut a, mut b) = (gen(120), gen(120));
            // 首尾空行會被正規化視為空檔，非本測試對象
            a.push("尾"); b.push("尾");
            check(&a, &b);
            b.pop(); b.push("另尾");
            check(&a, &b);
        }
    }

    fn raw(current: Option<&str>, new: &str) -> FileDiffPreview {
        FileDiffPreview { file_path: "檔".into(), current_content: current.map(Into::into), new_content: new.into(), is_new_file: current.is_none() }
    }

    fn lines(current: Option<&str>, new: &str) -> Option<Vec<String>> {
        changed_previews(vec![raw(current, new)]).pop().map(|p| p.lines)
    }

    #[test]
    fn known_results() {
        assert_eq!(diff("甲\r\n乙\n", "甲\n丙\n"), [" 甲", "-乙", "+丙"]);
        assert_eq!(diff("", "一"), ["+一"]);
        assert_eq!(diff("一", ""), ["-一"]);
        assert_eq!(diff("甲\n\n乙", "甲\n乙\n\n丙"), [" 甲", "-", " 乙", "+", "+丙"]);
        assert_eq!(diff("- 項\n+ 加", "- 項\n+ 加\n  縮排"), [" - 項", " + 加", "+  縮排"]);
    }

    #[test]
    fn omits_files_differing_only_in_line_endings() {
        for (current, new) in [("甲\r\n乙\r\n", "甲\n乙"), ("甲\r乙", "甲\n乙\n\n\n"), ("", "\n"), ("同", "同")] {
            assert_eq!(lines(Some(current), new), None, "{current:?} -> {new:?}");
        }
        assert!(lines(Some("甲\n乙"), "甲\n\n乙").is_some(), "中間空行屬實際變更");
        assert!(lines(Some("甲"), "甲 ").is_some(), "行尾空白屬實際變更");
    }

    #[test]
    fn keeps_new_files_even_when_blank() {
        assert_eq!(lines(None, ""), Some(vec![]));
        assert_eq!(lines(None, "\r\n"), Some(vec![]));
        assert_eq!(lines(None, "一\r\n二\r\n"), Some(vec!["+一".into(), "+二".into()]));
    }

    #[test]
    fn serializes_without_original_texts() {
        let json = serde_json::to_value(changed_previews(vec![raw(Some("舊"), "新")])).unwrap();
        assert_eq!(json, serde_json::json!([{ "filePath": "檔", "isNewFile": false, "lines": ["-舊", "+新"] }]));
    }

    #[test]
    fn single_replacement_in_large_files() {
        for n in [1000, 3000] {
            let old: Vec<String> = (0..n).map(|i| format!("行 {i}")).collect();
            let mut new = old.clone();
            new[n / 2] = "改".into();
            let out = diff(&old.join("\r\n"), &new.join("\n"));
            assert_eq!(out.len(), n + 1);
            assert_eq!(out[n / 2..n / 2 + 2], [format!("-行 {}", n / 2), "+改".into()]);
            assert_eq!(out.iter().filter(|l| l.starts_with(' ')).count(), n - 1);
        }
    }
}
