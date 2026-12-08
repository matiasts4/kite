//! Numeric semver comparison helper matching `plugin_runtime::catalog::is_newer_version`.

use std::cmp::Ordering;

#[derive(Debug, Clone, PartialEq, Eq)]
enum PreIdent {
    Num(u64),
    Str(String),
}

impl Ord for PreIdent {
    fn cmp(&self, other: &Self) -> Ordering {
        match (self, other) {
            (Self::Num(a), Self::Num(b)) => a.cmp(b),
            (Self::Num(_), Self::Str(_)) => Ordering::Less,
            (Self::Str(_), Self::Num(_)) => Ordering::Greater,
            (Self::Str(a), Self::Str(b)) => a.cmp(b),
        }
    }
}

impl PartialOrd for PreIdent {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedSemver {
    core: Vec<u64>,
    prerelease: Option<Vec<PreIdent>>,
}

fn parse_semver(raw: &str) -> Option<ParsedSemver> {
    let trimmed = raw.trim();
    let no_v = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    if no_v.is_empty() {
        return None;
    }

    let without_build = no_v.split_once('+').map(|(a, _)| a).unwrap_or(no_v);
    let (core_str, pre_str) = match without_build.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (without_build, None),
    };

    if core_str.is_empty() {
        return None;
    }

    let mut core = Vec::new();
    for seg in core_str.split('.') {
        if seg.is_empty() || !seg.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        core.push(seg.parse::<u64>().ok()?);
    }

    let prerelease = match pre_str {
        Some(p) if !p.trim().is_empty() => {
            let mut idents = Vec::new();
            for part in p.split('.') {
                if part.is_empty() {
                    return None;
                }
                if part.bytes().all(|b| b.is_ascii_digit()) {
                    idents.push(PreIdent::Num(part.parse::<u64>().ok()?));
                } else {
                    idents.push(PreIdent::Str(part.to_string()));
                }
            }
            Some(idents)
        }
        _ => None,
    };

    Some(ParsedSemver { core, prerelease })
}

fn compare_semver(remote: &str, local: &str) -> Option<Ordering> {
    let r = parse_semver(remote)?;
    let l = parse_semver(local)?;

    let max_len = r.core.len().max(l.core.len());
    for idx in 0..max_len {
        let rv = r.core.get(idx).copied().unwrap_or(0);
        let lv = l.core.get(idx).copied().unwrap_or(0);
        match rv.cmp(&lv) {
            Ordering::Equal => continue,
            non_eq => return Some(non_eq),
        }
    }

    Some(match (&r.prerelease, &l.prerelease) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(rp), Some(lp)) => rp.cmp(lp),
    })
}

/// Returns `true` when `remote` is strictly newer than `local` using numeric semver
/// comparison (ignoring an optional leading `v`/`V` prefix).
pub fn is_newer_version(remote: &str, local: &str) -> bool {
    compare_semver(remote, local) == Some(Ordering::Greater)
}
