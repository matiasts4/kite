use crate::remote::auth::is_tailscale_cgnat;
use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, UdpSocket};

pub const MAX_DETECTED_LAN_IPV4S: usize = 3;

pub fn is_private_lan_ipv4(ip: Ipv4Addr) -> bool {
    if ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_multicast()
        || is_tailscale_cgnat(ip)
    {
        return false;
    }
    let [a, b, ..] = ip.octets();
    (a == 192 && b == 168) || a == 10 || (a == 172 && (16..=31).contains(&b))
}

fn lan_ipv4_preference(ip: Ipv4Addr) -> u8 {
    let [a, b, ..] = ip.octets();
    if a == 192 && b == 168 {
        0
    } else if a == 10 {
        1
    } else if a == 172 && (16..=31).contains(&b) {
        2
    } else {
        3
    }
}

fn is_virtual_adapter_name(header: &str) -> bool {
    let lower = header.to_ascii_lowercase();
    [
        "vethernet",
        "wsl",
        "hyper-v",
        "vmware",
        "virtualbox",
        "vbox",
        "docker",
        "tailscale",
        "loopback",
        "teredo",
        "isatap",
        "bluetooth",
        "pseudo",
        "zerotier",
        "wireguard",
        "virbr",
        "br-",
        "veth",
        "utun",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

fn extract_first_ipv4(raw: &str) -> Option<Ipv4Addr> {
    for token in raw.split(|c: char| !c.is_ascii_digit() && c != '.') {
        if token.is_empty() || token.matches('.').count() != 3 {
            continue;
        }
        if let Ok(ip) = token.parse::<Ipv4Addr>() {
            return Some(ip);
        }
    }
    None
}

/// Locale-agnostic parser for Windows `ipconfig` output.
///
/// Adapter headings start at column 0 and end with `:`. Across Windows locales
/// (EN/ES/PT/FR/DE/IT/etc.), the IPv4 address row contains literal `"IPv4"`
/// (never matching Subnet Mask or Default Gateway rows).
pub fn parse_windows_ipconfig_lan_ipv4s(text: &str) -> Vec<Ipv4Addr> {
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    let mut in_virtual = false;

    for raw_line in text.lines() {
        let line = raw_line.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        if !line.starts_with(' ') && !line.starts_with('\t') && line.trim_end().ends_with(':') {
            in_virtual = is_virtual_adapter_name(line);
            continue;
        }
        if in_virtual {
            continue;
        }
        if !line.to_ascii_lowercase().contains("ipv4") {
            continue;
        }
        let value_part = line.split_once(':').map(|(_, rhs)| rhs).unwrap_or(line);
        if let Some(ip) = extract_first_ipv4(value_part) {
            if is_private_lan_ipv4(ip) && seen.insert(ip) {
                found.push(ip);
            }
        }
    }

    found
}

/// Parser for `ip -4 -o addr show scope global up` output on Linux.
pub fn parse_unix_ip_addr_lan_ipv4s(text: &str) -> Vec<Ipv4Addr> {
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    for line in text.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 4 {
            continue;
        }
        let iface = parts[1].trim_end_matches(':');
        if iface == "lo" || is_virtual_adapter_name(iface) {
            continue;
        }
        if let Some(inet_pos) = parts.iter().position(|p| *p == "inet") {
            if let Some(cidr) = parts.get(inet_pos + 1) {
                let ip_str = cidr.split('/').next().unwrap_or("");
                if let Ok(ip) = ip_str.parse::<Ipv4Addr>() {
                    if is_private_lan_ipv4(ip) && seen.insert(ip) {
                        found.push(ip);
                    }
                }
            }
        }
    }
    found
}

pub fn detect_primary_lan_ipv4() -> Option<Ipv4Addr> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;
    match sock.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_unspecified() && !ip.is_link_local() => {
            Some(ip)
        }
        _ => None,
    }
}

fn enumerate_os_lan_ipv4s() -> Vec<Ipv4Addr> {
    #[cfg(windows)]
    {
        if let Ok(out) = crate::hidden_exec::hidden_command("ipconfig").output() {
            return parse_windows_ipconfig_lan_ipv4s(&String::from_utf8_lossy(&out.stdout));
        }
        Vec::new()
    }
    #[cfg(target_os = "linux")]
    {
        if let Ok(out) = crate::hidden_exec::hidden_command("ip")
            .args(["-4", "-o", "addr", "show", "scope", "global", "up"])
            .output()
        {
            if out.status.success() {
                return parse_unix_ip_addr_lan_ipv4s(&String::from_utf8_lossy(&out.stdout));
            }
        }
        Vec::new()
    }
    #[cfg(all(not(windows), not(target_os = "linux")))]
    {
        Vec::new()
    }
}

pub fn merge_detected_lan_ipv4s(
    primary: Option<Ipv4Addr>,
    enumerated: Vec<Ipv4Addr>,
) -> Vec<String> {
    let mut ordered = Vec::new();
    let mut seen = HashSet::new();

    if let Some(ip) = primary {
        if !ip.is_loopback()
            && !ip.is_unspecified()
            && !ip.is_link_local()
            && !is_tailscale_cgnat(ip)
            && seen.insert(ip)
        {
            ordered.push(ip);
        }
    }

    let mut extras: Vec<Ipv4Addr> = enumerated
        .into_iter()
        .filter(|ip| is_private_lan_ipv4(*ip) && seen.insert(*ip))
        .collect();
    extras.sort_by_key(|ip| lan_ipv4_preference(*ip));
    ordered.extend(extras);
    ordered.truncate(MAX_DETECTED_LAN_IPV4S);
    ordered.into_iter().map(|ip| ip.to_string()).collect()
}

pub fn detect_lan_ipv4s() -> Vec<String> {
    merge_detected_lan_ipv4s(detect_primary_lan_ipv4(), enumerate_os_lan_ipv4s())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_spanish_and_english_windows_ipconfig_skipping_virtual_and_tailscale() {
        let sample = "\
Configuración IP de Windows

Adaptador desconocido Tailscale:
   Dirección IPv4. . . . . . . . . . . . . . : 100.95.165.4(Preferido)
   Máscara de subred . . . . . . . . . . . . : 255.255.255.255

Adaptador de Ethernet vEthernet (WSL (Hyper-V firewall)):
   Dirección IPv4. . . . . . . . . . . . . . : 172.24.16.1(Preferido)
   Máscara de subred . . . . . . . . . . . . : 255.255.240.0

Adaptador de Ethernet Ethernet:
   Dirección IPv4. . . . . . . . . . . . . . : 192.168.1.5
   Máscara de subred . . . . . . . . . . . . : 255.255.255.0
   Puerta de enlace predeterminada . . . . . : 192.168.1.1

Wireless LAN adapter Wi-Fi:
   IPv4 Address. . . . . . . . . . . . . . . : 192.168.1.12(Preferred)
   Subnet Mask . . . . . . . . . . . . . . . : 255.255.255.0
   Default Gateway . . . . . . . . . . . . . : 192.168.1.1

Ethernet adapter VMware Network Adapter VMnet8:
   IPv4 Address. . . . . . . . . . . . . . . : 192.168.99.1
";
        let ips = parse_windows_ipconfig_lan_ipv4s(sample);
        assert_eq!(
            ips,
            vec![Ipv4Addr::new(192, 168, 1, 5), Ipv4Addr::new(192, 168, 1, 12)]
        );
    }

    #[test]
    fn parses_linux_ip_addr_skipping_virtual_and_loopback() {
        let sample = "\
1: lo    inet 127.0.0.1/8 scope host lo
2: eth0    inet 192.168.1.20/24 brd 192.168.1.255 scope global dynamic eth0
3: wlan0    inet 10.0.0.45/24 brd 10.0.0.255 scope global dynamic wlan0
4: docker0    inet 172.17.0.1/16 scope global docker0
5: tailscale0    inet 100.88.1.2/32 scope global tailscale0
";
        let ips = parse_unix_ip_addr_lan_ipv4s(sample);
        assert_eq!(
            ips,
            vec![Ipv4Addr::new(192, 168, 1, 20), Ipv4Addr::new(10, 0, 0, 45)]
        );
    }

    #[test]
    fn merge_keeps_primary_first_dedupes_and_caps_at_three() {
        let merged = merge_detected_lan_ipv4s(
            Some(Ipv4Addr::new(10, 0, 0, 9)),
            vec![
                Ipv4Addr::new(172, 16, 4, 2),
                Ipv4Addr::new(192, 168, 1, 12),
                Ipv4Addr::new(10, 0, 0, 9),
                Ipv4Addr::new(192, 168, 2, 14),
            ],
        );
        assert_eq!(merged, vec!["10.0.0.9", "192.168.1.12", "192.168.2.14"]);
    }
}
