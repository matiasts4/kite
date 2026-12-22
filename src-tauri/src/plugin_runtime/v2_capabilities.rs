//! Plugin Platform v2 execution tiers, closed capability enum, SHA-256 consent
//! fingerprinting, and upgrade access-growth detection.

use std::collections::BTreeSet;
use std::fmt::{self, Write as _};
use std::str::FromStr;

use serde::{de, Deserialize, Deserializer, Serialize, Serializer};
use sha2::{Digest, Sha256};

const CONSENT_FINGERPRINT_DOMAIN: &str = "kite-consent-v2";
const NETWORK_HOSTS_PREFIX: &str = "network:hosts[";
const NETWORK_HOSTS_SUFFIX: &str = "]";

/// Five-tier execution ladder declared by `kite-plugin.json` v2 manifests.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PluginExecutionTier {
    Data,
    Declarative,
    SandboxedUi,
    ManagedSidecar,
    TrustedWorker,
}

impl PluginExecutionTier {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Data => "data",
            Self::Declarative => "declarative",
            Self::SandboxedUi => "sandboxed-ui",
            Self::ManagedSidecar => "managed-sidecar",
            Self::TrustedWorker => "trusted-worker",
        }
    }
}

impl fmt::Display for PluginExecutionTier {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for PluginExecutionTier {
    type Err = String;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "data" => Ok(Self::Data),
            "declarative" => Ok(Self::Declarative),
            "sandboxed-ui" => Ok(Self::SandboxedUi),
            "managed-sidecar" => Ok(Self::ManagedSidecar),
            "trusted-worker" => Ok(Self::TrustedWorker),
            other => Err(format!("Unknown plugin execution tier: {other}")),
        }
    }
}

/// Closed capability enum replacing free-form permission strings.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum PluginCapability {
    WorkspaceRead,
    WorkspaceWrite,
    AgentRead,
    AgentLaunch,
    TerminalRead,
    TerminalSend,
    McpInvoke,
    SidecarSpawn,
    HooksIntercept,
    StorageOwn,
    SecretsOwn,
    SettingsOwn,
    NotificationsShow,
    AppearanceWrite,
    NetworkHosts(Vec<String>),
}

impl PluginCapability {
    /// Parses a canonical capability string (`"workspace:read"`, `"network:hosts[api.github.com]"`).
    pub fn parse(raw: &str) -> Result<Self, String> {
        let trimmed = raw.trim();
        if let Some(inner) = trimmed
            .strip_prefix(NETWORK_HOSTS_PREFIX)
            .and_then(|rest| rest.strip_suffix(NETWORK_HOSTS_SUFFIX))
        {
            let hosts = normalize_network_hosts(inner.split(','))?;
            if hosts.is_empty() {
                return Err("network:hosts[...] requires at least one host".to_string());
            }
            return Ok(Self::NetworkHosts(hosts));
        }
        match trimmed {
            "workspace:read" => Ok(Self::WorkspaceRead), "workspace:write" => Ok(Self::WorkspaceWrite),
            "agent:read" => Ok(Self::AgentRead), "agent:launch" => Ok(Self::AgentLaunch),
            "terminal:read" => Ok(Self::TerminalRead), "terminal:send" => Ok(Self::TerminalSend),
            "mcp:invoke" => Ok(Self::McpInvoke), "sidecar:spawn" => Ok(Self::SidecarSpawn),
            "hooks:intercept" => Ok(Self::HooksIntercept), "storage:own" => Ok(Self::StorageOwn),
            "secrets:own" => Ok(Self::SecretsOwn), "settings:own" => Ok(Self::SettingsOwn),
            "notifications:show" => Ok(Self::NotificationsShow), "appearance:write" => Ok(Self::AppearanceWrite),
            other => Err(format!("Unknown plugin capability: {other}")),
        }
    }

    /// Formats this capability in canonical string form with normalized, sorted network hosts.
    pub fn to_canonical_string(&self) -> String {
        match self {
            Self::WorkspaceRead => "workspace:read".into(), Self::WorkspaceWrite => "workspace:write".into(),
            Self::AgentRead => "agent:read".into(), Self::AgentLaunch => "agent:launch".into(),
            Self::TerminalRead => "terminal:read".into(), Self::TerminalSend => "terminal:send".into(),
            Self::McpInvoke => "mcp:invoke".into(), Self::SidecarSpawn => "sidecar:spawn".into(),
            Self::HooksIntercept => "hooks:intercept".into(), Self::StorageOwn => "storage:own".into(),
            Self::SecretsOwn => "secrets:own".into(), Self::SettingsOwn => "settings:own".into(),
            Self::NotificationsShow => "notifications:show".into(), Self::AppearanceWrite => "appearance:write".into(),
            Self::NetworkHosts(hosts) => format!(
                "{NETWORK_HOSTS_PREFIX}{}{NETWORK_HOSTS_SUFFIX}",
                normalize_hosts_lossy(hosts.iter().map(String::as_str)).join(",")
            ),
        }
    }
}

impl fmt::Display for PluginCapability {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.to_canonical_string())
    }
}

impl FromStr for PluginCapability {
    type Err = String;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::parse(s)
    }
}

impl Serialize for PluginCapability {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_canonical_string())
    }
}

impl<'de> Deserialize<'de> for PluginCapability {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Self::parse(&String::deserialize(deserializer)?).map_err(de::Error::custom)
    }
}

/// Diff between previously granted and newly requested plugin capabilities.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessGrowthReport {
    pub requires_reconsent: bool,
    /// Newly requested discrete capabilities (excluding `NetworkHosts`, diffed by host).
    pub added_capabilities: Vec<PluginCapability>,
    /// Previously granted discrete capabilities no longer requested.
    pub removed_capabilities: Vec<PluginCapability>,
    /// Newly requested normalized network hosts not present in `granted`.
    pub added_network_hosts: Vec<String>,
    /// Previously granted normalized network hosts no longer requested.
    pub removed_network_hosts: Vec<String>,
}

fn normalize_single_host(raw: &str) -> Result<String, String> {
    let host = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() {
        return Err("Empty host entry in network:hosts".to_string());
    }
    if host == "*" {
        return Err("Unrestricted wildcard host '*' is not permitted".to_string());
    }
    if host.len() > 255
        || !host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '*' | ':'))
    {
        return Err(format!("Invalid host entry in network:hosts: {host}"));
    }
    Ok(host)
}

fn normalize_network_hosts<'a>(items: impl Iterator<Item = &'a str>) -> Result<Vec<String>, String> {
    let mut set = BTreeSet::new();
    for raw in items {
        set.insert(normalize_single_host(raw)?);
    }
    Ok(set.into_iter().collect())
}

fn normalize_hosts_lossy<'a>(items: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut set = BTreeSet::new();
    for raw in items {
        let host = raw.trim().trim_end_matches('.').to_ascii_lowercase();
        if !host.is_empty() {
            set.insert(host);
        }
    }
    set.into_iter().collect()
}

fn partition_capabilities(caps: &[PluginCapability]) -> (BTreeSet<PluginCapability>, BTreeSet<String>) {
    let mut unit = BTreeSet::new();
    let mut hosts = BTreeSet::new();
    for cap in caps {
        match cap {
            PluginCapability::NetworkHosts(list) => {
                for raw in list {
                    let host = raw.trim().trim_end_matches('.').to_ascii_lowercase();
                    if !host.is_empty() {
                        hosts.insert(host);
                    }
                }
            }
            other => {
                unit.insert(other.clone());
            }
        }
    }
    (unit, hosts)
}

/// Returns a deterministic, deduplicated capability list with merged, normalized `NetworkHosts`.
pub fn canonicalize_capabilities(capabilities: &[PluginCapability]) -> Vec<PluginCapability> {
    let (mut unit, hosts) = partition_capabilities(capabilities);
    if !hosts.is_empty() {
        unit.insert(PluginCapability::NetworkHosts(hosts.into_iter().collect()));
    }
    unit.into_iter().collect()
}

/// Computes a deterministic SHA-256 hex consent fingerprint for `plugin_id` and `capabilities`.
/// Capability ordering, duplicates, host casing, and host ordering do not affect the digest.
pub fn compute_consent_fingerprint(plugin_id: &str, capabilities: &[PluginCapability]) -> String {
    let normalized_id = plugin_id.trim().to_ascii_lowercase();
    let mut hasher = Sha256::new();
    hasher.update(CONSENT_FINGERPRINT_DOMAIN.as_bytes());
    hasher.update(b"\n");
    hasher.update(normalized_id.as_bytes());
    hasher.update(b"\n");
    for cap in canonicalize_capabilities(capabilities) {
        hasher.update(cap.to_canonical_string().as_bytes());
        hasher.update(b"\n");
    }
    let mut hex = String::with_capacity(64);
    for byte in hasher.finalize() {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

/// Compares granted vs requested capabilities to detect any privilege expansion on update.
/// Identical or narrower requests yield `requires_reconsent == false`.
pub fn compute_access_growth(
    granted: &[PluginCapability],
    requested: &[PluginCapability],
) -> AccessGrowthReport {
    let (granted_unit, granted_hosts) = partition_capabilities(granted);
    let (requested_unit, requested_hosts) = partition_capabilities(requested);
    let added_capabilities: Vec<PluginCapability> =
        requested_unit.difference(&granted_unit).cloned().collect();
    let removed_capabilities: Vec<PluginCapability> =
        granted_unit.difference(&requested_unit).cloned().collect();
    let added_network_hosts: Vec<String> =
        requested_hosts.difference(&granted_hosts).cloned().collect();
    let removed_network_hosts: Vec<String> =
        granted_hosts.difference(&requested_hosts).cloned().collect();
    AccessGrowthReport {
        requires_reconsent: !added_capabilities.is_empty() || !added_network_hosts.is_empty(),
        added_capabilities,
        removed_capabilities,
        added_network_hosts,
        removed_network_hosts,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_capability_parse_and_format_round_trip() {
        let all = [
            "workspace:read", "workspace:write", "agent:read", "agent:launch",
            "terminal:read", "terminal:send", "mcp:invoke", "sidecar:spawn",
            "hooks:intercept", "storage:own", "secrets:own", "settings:own",
            "notifications:show", "appearance:write",
        ];
        for raw in all {
            assert_eq!(PluginCapability::parse(raw).unwrap().to_canonical_string(), raw);
        }
        let hosts = PluginCapability::parse("network:hosts[ API.GitHub.com., api.linear.app, api.github.com ]")
            .expect("valid host allowlist");
        assert_eq!(hosts, PluginCapability::NetworkHosts(vec!["api.github.com".into(), "api.linear.app".into()]));
        assert_eq!(hosts.to_canonical_string(), "network:hosts[api.github.com,api.linear.app]");
        for bad in ["network:hosts[]", "network:hosts[*]", "network:hosts[https://example.com/a]", "shell:unrestricted"] {
            assert!(PluginCapability::parse(bad).is_err(), "expected error for {bad}");
        }
    }

    #[test]
    fn execution_tier_round_trips() {
        for (raw, expected) in [
            ("data", PluginExecutionTier::Data),
            ("declarative", PluginExecutionTier::Declarative),
            ("sandboxed-ui", PluginExecutionTier::SandboxedUi),
            ("managed-sidecar", PluginExecutionTier::ManagedSidecar),
            ("trusted-worker", PluginExecutionTier::TrustedWorker),
        ] {
            assert_eq!(PluginExecutionTier::from_str(raw).unwrap(), expected);
            assert_eq!(expected.to_string(), raw);
        }
        assert!(PluginExecutionTier::from_str("kernel").is_err());
    }

    #[test]
    fn consent_fingerprint_is_order_independent_and_normalized() {
        let a = vec![
            PluginCapability::WorkspaceRead,
            PluginCapability::NetworkHosts(vec!["API.Example.com.".into(), "cdn.example.com".into()]),
            PluginCapability::StorageOwn,
        ];
        let b = vec![
            PluginCapability::StorageOwn,
            PluginCapability::NetworkHosts(vec!["cdn.example.com".into()]),
            PluginCapability::WorkspaceRead,
            PluginCapability::WorkspaceRead,
            PluginCapability::NetworkHosts(vec!["api.example.com".into()]),
        ];
        let fp_a = compute_consent_fingerprint("Acme.Demo", &a);
        assert_eq!(fp_a.len(), 64);
        assert_eq!(fp_a, compute_consent_fingerprint(" acme.demo ", &b));
        assert_ne!(fp_a, compute_consent_fingerprint("acme.other", &a));
    }

    #[test]
    fn access_growth_detects_expansion_and_ignores_shrinkage() {
        let granted = vec![
            PluginCapability::WorkspaceRead,
            PluginCapability::StorageOwn,
            PluginCapability::NetworkHosts(vec!["api.github.com".into(), "status.github.com".into()]),
        ];
        assert!(!compute_access_growth(&granted, &granted).requires_reconsent);
        let narrower = compute_access_growth(
            &granted,
            &[PluginCapability::WorkspaceRead, PluginCapability::NetworkHosts(vec!["API.GITHUB.COM".into()])],
        );
        assert!(!narrower.requires_reconsent);
        assert_eq!(narrower.removed_capabilities, vec![PluginCapability::StorageOwn]);
        assert_eq!(narrower.removed_network_hosts, vec!["status.github.com".to_string()]);
        let wider = compute_access_growth(
            &granted,
            &[
                PluginCapability::WorkspaceRead,
                PluginCapability::WorkspaceWrite,
                PluginCapability::NetworkHosts(vec!["api.github.com".into(), "hooks.slack.com".into()]),
            ],
        );
        assert!(wider.requires_reconsent);
        assert_eq!(wider.added_capabilities, vec![PluginCapability::WorkspaceWrite]);
        assert_eq!(wider.added_network_hosts, vec!["hooks.slack.com".to_string()]);
    }
}
