//! A live check's window, kept out of the owner's sight (#779). The live
//! checks (docs/agents/live-checks.md) run on the owner's own machine, many
//! times a day, while the owner works or plays a fullscreen game; a window
//! they open must never be drawn where the owner can see it.
//!
//! Only a debug window attached to a labelled endpoint with
//! `ERSA_BACKGROUND=1` is opened this way ([`wanted`]); every other window
//! opens as before. Such a window is real in every way Playwright sees it
//! (it renders, takes input over the DevTools protocol, shows and hides), and
//! out of sight in every way a person could see it:
//!
//! - It is created hidden, and moved before it is first shown: Tao places a
//!   window asked for on no monitor at the system's default place instead,
//!   so the position cannot be given at creation.
//! - It sits wholly beside every monitor ([`beside_every_monitor`]), so it is
//!   drawn on none of them, at any place in the z-order.
//! - It is cloaked: Windows' compositor draws it nowhere, and leaves it out of
//!   Alt+Tab and Task View, even if Windows moves it onto a monitor (as it
//!   may when the monitors change).
//! - It has no taskbar button, and never takes the focus: it is built unable
//!   to, and showing it again never asks for the foreground, which Tao asks
//!   for with a pretend Alt key press when Windows refuses.

use tauri::{PhysicalPosition, Runtime, WebviewWindow};

/// Whether a window opens out of sight, from its endpoint label and
/// `ERSA_BACKGROUND`: only a label-attached window the live checks start
/// (they set `ERSA_BACKGROUND=1`). A window the user opens has no label.
pub fn wanted(label: Option<&str>, background: Option<&str>) -> bool {
    label.is_some() && background == Some("1")
}

/// A monitor's whole area, in physical pixels: left, top, width, height.
pub type Area = (i32, i32, u32, u32);

/// Where a window of `size` (physical width, height) goes so it overlaps no
/// monitor of `monitors`: left of the leftmost one, level with its top, with
/// a gap as wide as the window itself, so a change of scale that doubles its
/// width still leaves it clear.
pub fn beside_every_monitor(monitors: &[Area], size: (u32, u32)) -> (i32, i32) {
    let (left, top) = monitors
        .iter()
        .map(|&(x, y, _, _)| (x, y))
        .min_by_key(|&(x, _)| x)
        .unwrap_or((0, 0));
    let width = i32::try_from(size.0).unwrap_or(i32::MAX / 4);
    (left.saturating_sub(width.saturating_mul(2)), top)
}

/// Shows `window`, built hidden and unable to take the focus, out of sight:
/// cloaked, moved beside every monitor, then shown without a taskbar button.
pub fn open<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    cloak(window)?;
    let monitors: Vec<Area> = window
        .available_monitors()?
        .iter()
        .map(|m| {
            let (at, size) = (m.position(), m.size());
            (at.x, at.y, size.width, size.height)
        })
        .collect();
    let size = window.outer_size()?;
    let (x, y) = beside_every_monitor(&monitors, (size.width, size.height));
    window.set_position(PhysicalPosition::new(x, y))?;
    show(window)
}

/// Shows `window` again where it is, as the tray icon's click would, and never
/// asks for the focus. Explorer gives a window a taskbar button each time it
/// is shown, so the button is taken away again after each show.
pub fn show<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    window.unminimize()?;
    window.show()?;
    window.set_skip_taskbar(true)
}

/// Asks Windows' compositor to draw the window nowhere (DWMWA_CLOAK). The
/// window stays shown to everything else: its page keeps rendering, and
/// Windows' window list still says it is visible.
#[cfg(windows)]
#[allow(unsafe_code)]
fn cloak<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    use windows_sys::Win32::Graphics::Dwm::{DWMWA_CLOAK, DwmSetWindowAttribute};
    let hwnd = window.hwnd()?;
    // A Win32 BOOL: nonzero cloaks.
    let on: i32 = 1;
    // SAFETY: `hwnd` is this process's live window, and the attribute's value
    // is a BOOL read from `on`, which outlives the call.
    let result = unsafe {
        DwmSetWindowAttribute(
            hwnd.0,
            DWMWA_CLOAK as u32,
            (&raw const on).cast(),
            size_of::<i32>() as u32,
        )
    };
    if result < 0 {
        return Err(std::io::Error::from_raw_os_error(result).into());
    }
    Ok(())
}

/// Elsewhere the window has only its position to keep it out of sight.
#[cfg(not(windows))]
fn cloak<R: Runtime>(_window: &WebviewWindow<R>) -> tauri::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Whether two rectangles (left, top, width, height) share any pixel.
    fn overlap(a: (i32, i32, i64, i64), b: Area) -> bool {
        let (ax, ay, aw, ah) = (a.0 as i64, a.1 as i64, a.2, a.3);
        let (bx, by, bw, bh) = (b.0 as i64, b.1 as i64, b.2 as i64, b.3 as i64);
        ax < bx + bw && bx < ax + aw && ay < by + bh && by < ay + ah
    }

    #[test]
    fn only_a_live_checks_window_opens_out_of_sight() {
        assert!(wanted(Some("live-1"), Some("1")));
        // The user's own window, and every release build, has no label.
        assert!(!wanted(None, Some("1")));
        assert!(!wanted(Some("live-1"), None));
        assert!(!wanted(Some("live-1"), Some("0")));
    }

    #[test]
    fn the_window_overlaps_no_monitor_even_at_twice_its_width() {
        let layouts: [&[Area]; 4] = [
            // One monitor.
            &[(0, 0, 1920, 1080)],
            // A second monitor left of the main one, lower down.
            &[(0, 0, 2560, 1440), (-1920, 360, 1920, 1080)],
            // Stacked, the upper one further left.
            &[(0, 0, 3840, 2160), (-500, -1440, 2560, 1440)],
            // A tall portrait monitor right of the main one.
            &[(0, 0, 1920, 1080), (1920, -840, 1080, 1920)],
        ];
        for monitors in layouts {
            // 1200 x 800 at 100 % and at 300 %, with Windows' frame.
            for (w, h) in [(1216, 839), (3622, 2470)] {
                let (x, y) = beside_every_monitor(monitors, (w, h));
                for scale in [1, 2] {
                    let window = (x, y, i64::from(w) * scale, i64::from(h) * scale);
                    for &monitor in monitors {
                        assert!(
                            !overlap(window, monitor),
                            "{window:?} overlaps {monitor:?} in {monitors:?}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn with_no_monitor_listed_it_still_goes_left_of_the_origin() {
        assert_eq!(beside_every_monitor(&[], (1216, 839)), (-2432, 0));
    }
}
