# Mobile flow checks (D3)

Run from `mobile/`:

```sh
flutter analyze
flutter test
flutter test integration_test/main_flows_test.dart -d <android-device-id>
```

`flutter test` runs the host widget/unit suite. The separate integration command
requires a connected Android device or emulator with the app's native plugins.
It installs a debug test build, so use a development device. No production API,
account, camera permission, gallery selection or model download is required.

The integration suite covers:

- Translate: type and debounce, check the HTTP payload/result, copy through the
  native clipboard, swap languages and record history.
- Share-in sheet: render the compact entry, copy through the native clipboard,
  and verify replace/open-in-app method-channel payloads.
- Photo: generate a local image, decode/crop it, run real Latin ML Kit OCR,
  select recognized text, translate, reselect and return the text to translation.

HTTP responses, SharedPreferences and the app's external-intent bridge are
fixtures. History is checked in the isolated preference store. These tests do
not prove Android intent delivery, activity return results, disk persistence,
live translation quality, camera/gallery behavior or iOS compatibility. Existing
widget tests additionally cover stale responses, share permission reset, invalid
image recovery, crop geometry, translation retries and camera denial.

The suite uses the device's current theme and text scale. It scrolls lazy content
into view, waits for copy feedback to disappear, and fails on missed taps.

## Performance follow-up

Debug test duration is not cold-start latency. On a responsive device, run:

```sh
flutter run --profile -d <android-device-id> --trace-startup
```

Record device/build mode, first-frame timings from Flutter's startup trace and
multiple process-cold launches in `../../docs/MOBILE-UX-AUDIT.md`. Measure reader
scrolling separately with frame timings in profile mode. Do not claim the
under-two-second target from debug runs or from pumping `SwipelateApp` in tests;
this suite bypasses `main()` initialization.
