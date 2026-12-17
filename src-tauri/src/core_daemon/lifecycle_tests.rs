use super::*;

#[test]
fn parse_semver_tuple_handles_standard_prefixes_and_suffixes() {
    assert_eq!(parse_semver_tuple("0.1.139"), Some((0, 1, 139)));
    assert_eq!(parse_semver_tuple("v0.1.139"), Some((0, 1, 139)));
    assert_eq!(parse_semver_tuple("V1.2.3"), Some((1, 2, 3)));
    assert_eq!(parse_semver_tuple(" 0.2.0-rc1 "), Some((0, 2, 0)));
    assert_eq!(parse_semver_tuple("1.0.5+build.42"), Some((1, 0, 5)));
    assert_eq!(parse_semver_tuple("0.1"), None);
    assert_eq!(parse_semver_tuple("0.1.2.3"), None);
    assert_eq!(parse_semver_tuple("invalid"), None);
    assert_eq!(parse_semver_tuple(""), None);
}

#[test]
fn is_daemon_older_performs_strict_semver_comparison() {
    assert!(is_daemon_older("0.1.0", "0.1.1"));
    assert!(is_daemon_older("v0.1.9", "0.1.10"));
    assert!(is_daemon_older("0.9.99", "1.0.0"));
    assert!(is_daemon_older("0.1.0-rc1", "0.1.1"));

    assert!(!is_daemon_older("0.1.1", "0.1.1"));
    assert!(!is_daemon_older("v0.1.1", "0.1.1"));
    assert!(!is_daemon_older("0.1.2", "0.1.1"));
    assert!(!is_daemon_older("0.2.0", "0.1.99"));
    assert!(!is_daemon_older("1.0.0", "0.99.99"));

    // Unparseable versions never trigger replacement loops.
    assert!(!is_daemon_older("unknown", "0.1.1"));
    assert!(!is_daemon_older("0.1.0", "unknown"));
    assert!(!is_daemon_older("", "0.1.1"));
}

#[test]
fn should_replace_running_daemon_respects_missing_and_older_versions() {
    assert!(should_replace_running_daemon(Some("0.1.0"), "0.1.1"));
    assert!(!should_replace_running_daemon(Some("0.1.1"), "0.1.1"));
    assert!(!should_replace_running_daemon(Some("0.2.0"), "0.1.1"));
    assert!(!should_replace_running_daemon(None, "0.1.1"));
}

#[test]
fn should_gui_host_remote_gateway_avoids_duplicate_port_binding() {
    assert!(should_gui_host_remote_gateway(false, false));
    assert!(should_gui_host_remote_gateway(false, true));
    assert!(!should_gui_host_remote_gateway(true, false));
    assert!(should_gui_host_remote_gateway(true, true));
}
