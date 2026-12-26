//! Windows WebView2 monitor DPI / rasterization scale synchronization and single-hop
//! controller resume helpers (submodule of `crate::browser`).

/// Decides whether `ICoreWebView2Controller3::SetRasterizationScale` should be called
/// to reconcile the child WebView2's current rasterization scale with the host window DPI.
///
/// Child WebView2 surfaces created offscreen at `(-10000, -10000)` initialize at `1.0x` (96 DPI)
/// even when the host window sits on a `1.25x` / `1.5x` / `2.0x` monitor, causing blurry
/// compositing until a reload or scale event occurs.
pub(super) fn should_sync_rasterization_scale(
    current_raster_scale: f64,
    window_scale: f64,
    force_sync: bool,
) -> Option<f64> {
    if !window_scale.is_finite() || !(0.5..=4.0).contains(&window_scale) {
        return None;
    }
    if !current_raster_scale.is_finite() || current_raster_scale <= 0.0 {
        return Some(window_scale);
    }
    let diff = (current_raster_scale - window_scale).abs();
    if diff <= 0.005 {
        return None;
    }
    if force_sync || window_scale > 1.005 || current_raster_scale < 0.995 || diff > 0.05 {
        return Some(window_scale);
    }
    None
}

#[cfg(windows)]
pub(super) fn configure_child_controller_dpi(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    window_scale: f64,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller3, COREWEBVIEW2_BOUNDS_MODE_USE_RAW_PIXELS,
    };
    use windows::core::Interface;

    let Ok(controller3) = controller.cast::<ICoreWebView2Controller3>() else {
        return;
    };
    let _ = unsafe { controller3.SetBoundsMode(COREWEBVIEW2_BOUNDS_MODE_USE_RAW_PIXELS) };
    let _ = unsafe { controller3.SetShouldDetectMonitorScaleChanges(true) };
    let mut current = 0.0f64;
    let _ = unsafe { controller3.RasterizationScale(&mut current) };
    if let Some(target) = should_sync_rasterization_scale(current, window_scale, true) {
        let _ = unsafe { controller3.SetRasterizationScale(target) };
    }
}

#[cfg(windows)]
pub(super) fn sync_child_controller_dpi(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    window_scale: f64,
    force_sync: bool,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller3;
    use windows::core::Interface;

    let Ok(controller3) = controller.cast::<ICoreWebView2Controller3>() else {
        return;
    };
    let mut current = 0.0f64;
    if unsafe { controller3.RasterizationScale(&mut current) }.is_err() {
        current = 0.0;
    }
    if let Some(target) = should_sync_rasterization_scale(current, window_scale, force_sync) {
        let _ = unsafe { controller3.SetRasterizationScale(target) };
    }
}

#[cfg(windows)]
pub(super) fn read_child_controller_rasterization_scale(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
) -> Option<f64> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller3;
    use windows::core::Interface;

    let controller3 = controller.cast::<ICoreWebView2Controller3>().ok()?;
    let mut current = 0.0f64;
    unsafe { controller3.RasterizationScale(&mut current) }.ok()?;
    (current.is_finite() && current > 0.0).then_some(current)
}

#[cfg(windows)]
pub(super) fn resume_controller_inline(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, ICoreWebView2_3, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows::core::Interface;

    if let Ok(core) = unsafe { controller.CoreWebView2() } {
        if let Ok(core3) = core.cast::<ICoreWebView2_3>() {
            let _ = unsafe { core3.Resume() };
        }
        if let Ok(core19) = core.cast::<ICoreWebView2_19>() {
            let _ = unsafe {
                core19.SetMemoryUsageTargetLevel(COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL)
            };
        }
    }
}
