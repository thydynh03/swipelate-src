# Issue #94: blocked by tao's window-relative position units

Status: unresolved. Stopped under the owner's explicit instruction to report
instead of guessing if the requested physical space cannot be matched safely.
No production code or tests were changed.

## Verified local dependency source

Cargo.lock pins tao 0.37.1, tauri 2.12.3 and tauri-runtime-wry 2.12.1.
The inspected registry root is
`C:/Users/ASUS/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/`.
Paths and line numbers below are relative to that root:

- `tauri-2.12.3/src/webview/webview_window.rs:2387`: WebviewWindow's
  set_position forwards to its Window.
- `tauri-2.12.3/src/window/mod.rs:1963-1968`: Window forwards the position
  unchanged to the runtime dispatcher.
- `tauri-runtime-wry-2.12.1/src/lib.rs:2208-2212,3434`: the dispatcher queues
  SetPosition; the handler calls tao's set_outer_position with that position.
- `tao-0.37.1/src/platform_impl/macos/window.rs:726-731`: set_outer_position
  reads self.scale_factor(), converts the supplied position to logical units
  using that factor, then schedules set_frame_top_left_point_async.
- The same file, lines 883-885: scale_factor reads the target NSWindow's
  backingScaleFactor. This is the window's current scale, not the scale of
  the display containing the requested destination point.
- `dpi-0.1.2/src/lib.rs:486-490,754-758`: physical-to-logical position conversion
  divides both global coordinates by the supplied scale.
- `tao-0.37.1/src/platform_impl/macos/util/mod.rs:94-98`: window_position
  preserves logical x and flips y about CGDisplay::main().pixels_high().
- `tao-0.37.1/src/platform_impl/macos/window.rs:704-711`: outer_position
  multiplies the global logical position by the window's current scale.
- `tao-0.37.1/src/platform_impl/macos/monitor.rs:225-230`: monitor position
  instead multiplies CGDisplayBounds' global origin by that monitor's scale.

## Concrete contradiction

Take a 2x primary display with top-left logical frame (0, 0, 1440, 900), and
an adjacent 1x display with frame (1440, 0, 1920, 1080). A destination at
(1500, 100) global top-left points is on the 1x display.

If the popup currently has backingScaleFactor 2, set_position requires
(3000, 200) physical units to arrive at (1500, 100) logical points. If the
same popup currently has backingScaleFactor 1, it requires (1500, 100).
The display list and destination are identical in these two cases. Therefore
no function of only that list and point can supply the correct physical
position for both. This x-coordinate contradiction is independent of y-axis
orientation. Negative origins or stacked displays do not remove it.

Multiplying coordinates by their containing display's scale also loses a
unique inverse: (750, 100) on the 2x primary and (1500, 200) on the 1x display
both become (1500, 200). Rectangles spanning displays cannot be represented
as one reversible rectangle with this rule. Choosing a nearest display for
outside points does not repair either contradiction.

The app passes PhysicalPosition directly in src-tauri/src/popup.rs:199 and
src-tauri/src/capture.rs:217. Replacing SCALE sites in macos.rs alone would
leave these consumers subject to the mismatch.

## Required follow-up before implementation

Define a coordinate contract that includes the window positioning boundary,
monitor lookup, capture rectangles and OCR offsets. One possible direction
is to retain global logical points for macOS placement and pass a logical
position to tao, while keeping explicit display identity and local pixel
coordinates for captures. That is a proposal, not a verified implementation.
Window scaling, asynchronous moves, display changes, and rectangles spanning
displays need native macOS validation. The requested platform-neutral mapping
and its mixed-scale, negative-origin, stacked, outside-point and spanning-rect
tests remain unimplemented because their contract is not yet safe.
