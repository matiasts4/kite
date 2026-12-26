use super::*;

#[test]
fn compact_open_output_surfaces_display_url_reused_revealed_false_nav_error_and_discovered_servers()
{
    let payload = json!({
        "ok": true,
        "action": "open",
        "surfaceId": "agent-tab-1",
        "reused": true,
        "isolated": false,
        "revealed": false,
        "navigatedReady": false,
        "readinessDiagnostics": {
            "readyState": "loading",
            "inFlightCount": 3,
            "elapsedMs": 12400
        },
        "surface": { "displayUrl": "http://localhost:3000/login" },
        "navigationError": {
            "code": "ERR_CONNECTION_REFUSED",
            "title": "Local server isn't running",
            "message": "Nothing is responding at http://localhost:3000/login.",
            "url": "http://localhost:3000/login",
            "isLocalhost": true,
            "occurredAtMs": 12345
        },
        "discoveredServers": ["http://localhost:5173", "http://127.0.0.1:4173"]
    });
    let compact =
        format_compact_browser_mcp_output("open", &payload).expect("compact open output");
    assert!(
        compact.contains("url=http://localhost:3000/login"),
        "expected displayUrl in open output, got: {compact}"
    );
    assert!(compact.contains("reused=true"), "got: {compact}");
    assert!(compact.contains("revealed=false"), "got: {compact}");
    assert!(compact.contains("readyState=loading"), "got: {compact}");
    assert!(compact.contains("inFlight=3"), "got: {compact}");
    assert!(compact.contains("ERR_CONNECTION_REFUSED"), "got: {compact}");
    assert!(compact.contains("Nothing is responding"), "got: {compact}");
    assert!(
        compact.contains("reachableLocalServers: http://localhost:5173, http://127.0.0.1:4173"),
        "got: {compact}"
    );
}

#[test]
fn compact_tabs_and_discover_outputs_surface_display_url_and_owner_thread() {
    let tabs_payload = json!({
        "ok": true,
        "action": "tabs",
        "tabs": [
            {
                "surfaceId": "agent-tab-1",
                "displayUrl": "http://localhost:5173/dashboard",
                "title": "Dashboard",
                "ownerKind": "user",
                "ownerThreadId": "thread-abc",
                "visible": true
            }
        ]
    });
    let tabs_out =
        format_compact_browser_mcp_output("tabs", &tabs_payload).expect("compact tabs output");
    assert!(
        tabs_out.contains(
            "agent-tab-1 owner=user visible=true thread=thread-abc http://localhost:5173/dashboard \"Dashboard\""
        ),
        "got: {tabs_out}"
    );

    let discover_payload = json!({
        "ok": true,
        "action": "discover",
        "servers": [],
        "openTabs": [
            {
                "surfaceId": "agent-tab-2",
                "displayUrl": "http://localhost:3000/settings",
                "title": "Settings",
                "ownerKind": "agent",
                "ownerThreadId": "thread-xyz",
                "visible": false
            }
        ]
    });
    let discover_out = format_compact_browser_mcp_output("discover", &discover_payload)
        .expect("compact discover output");
    assert!(
        discover_out.contains(
            "tab agent-tab-2 owner=agent visible=false thread=thread-xyz http://localhost:3000/settings \"Settings\""
        ),
        "got: {discover_out}"
    );
}
