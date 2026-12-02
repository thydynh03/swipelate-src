import 'package:flutter/material.dart';

/// Logo source: website/assets/icon.svg and src-tauri/icons/icon.png.
/// Raster sampling confirms coral #ff5f6d (2,516 opaque pixels) and peach
/// #ffb199 (4,721); amber #ffc371 is the SVG gradient's other endpoint.
abstract final class AppColors {
  static const coral = Color(0xffff5f6d);
  static const peach = Color(0xffffb199);
  static const amber = Color(0xffffc371);
  // Coral at 72% over black: readable small text / white button labels.
  static const coralInk = Color(0xffb8444e);

  // Neutral foundations shared with src/styles.css, independent of the accent.
  static const canvas = Color(0xffffffff);
  static const surface = Color(0xfff5f6f8);
  static const ink = Color(0xff16181d);
  static const muted = Color(0xff666d7a);
  static const border = Color(0xffd9dce3);
  static const darkCanvas = Color(0xff1d1f24);
  static const darkSurface = Color(0xff272a31);
  static const darkInk = Color(0xffeceef2);
  static const darkMuted = Color(0xff9aa1ae);
  static const darkBorder = Color(0xff3a3e48);
  static const error = Color(0xffc0392b);
  static const darkError = Color(0xffff8a7a);
}

abstract final class AppSpacing {
  static const xs = 4.0;
  static const compact = 6.0;
  static const sm = 8.0;
  static const controlGap = 10.0;
  static const md = 12.0;
  static const fieldInset = 14.0;
  static const lg = 16.0;
  static const sectionInset = 18.0;
  static const xl = 20.0;
  static const xxl = 24.0;
  static const xxxl = 28.0;
  static const touchTarget = 48.0;
}

abstract final class AppRadius {
  static const small = 8.0;
  static const control = 10.0;
  static const card = 12.0;
  static const sheet = 20.0;
}

/// Android uses the platform sans serif, matching the desktop's system font.
abstract final class AppTypography {
  static const heading = TextStyle(
    fontSize: 32,
    height: 1.15,
    fontWeight: FontWeight.w700,
    letterSpacing: -.8,
  );
  static const title = TextStyle(
    fontSize: 21,
    height: 1.3,
    fontWeight: FontWeight.w700,
  );
  static const body = TextStyle(fontSize: 15, height: 1.45);
  static const label = TextStyle(fontSize: 14, fontWeight: FontWeight.w600);
  static const caption = TextStyle(fontSize: 12, height: 1.4);
  static const result = TextStyle(fontSize: 21, height: 1.35);
  static const emphasis = TextStyle(fontWeight: FontWeight.w700);
  static const wordmark = TextStyle(
    fontSize: 23,
    fontWeight: FontWeight.w800,
    letterSpacing: -.8,
  );
}

ThemeData swipelateTheme({Brightness brightness = Brightness.light}) {
  final dark = brightness == Brightness.dark;
  final canvas = dark ? AppColors.darkCanvas : AppColors.canvas;
  final surface = dark ? AppColors.darkSurface : AppColors.surface;
  final ink = dark ? AppColors.darkInk : AppColors.ink;
  final muted = dark ? AppColors.darkMuted : AppColors.muted;
  final border = dark ? AppColors.darkBorder : AppColors.border;
  final accent = dark ? AppColors.peach : AppColors.coralInk;
  final onAccent = dark ? AppColors.ink : AppColors.canvas;
  // Explicit roles prevent Material's seed palette tinting neutral surfaces.
  final scheme = ColorScheme(
    brightness: brightness,
    primary: accent,
    onPrimary: onAccent,
    primaryContainer: surface,
    onPrimaryContainer: ink,
    secondary: accent,
    onSecondary: onAccent,
    secondaryContainer: surface,
    onSecondaryContainer: ink,
    tertiary: accent,
    onTertiary: onAccent,
    tertiaryContainer: surface,
    onTertiaryContainer: ink,
    error: dark ? AppColors.darkError : AppColors.error,
    onError: onAccent,
    errorContainer: surface,
    onErrorContainer: dark ? AppColors.darkError : AppColors.error,
    surface: canvas,
    onSurface: ink,
    onSurfaceVariant: muted,
    surfaceContainerLowest: canvas,
    surfaceContainerLow: surface,
    surfaceContainer: surface,
    surfaceContainerHigh: surface,
    surfaceContainerHighest: surface,
    surfaceDim: surface,
    surfaceBright: canvas,
    outline: muted,
    outlineVariant: border,
    inverseSurface: dark ? AppColors.surface : AppColors.darkSurface,
    onInverseSurface: dark ? AppColors.ink : AppColors.darkInk,
    inversePrimary: dark ? AppColors.coralInk : AppColors.peach,
    surfaceTint: Colors.transparent,
    shadow: Colors.black,
    scrim: Colors.black,
  );
  final base = ThemeData(
    useMaterial3: true,
    brightness: brightness,
    colorScheme: scheme,
    scaffoldBackgroundColor: canvas,
  );
  final inputBorder = OutlineInputBorder(
    borderRadius: BorderRadius.circular(AppRadius.card),
    borderSide: BorderSide(color: border),
  );
  final controlShape = RoundedRectangleBorder(
    borderRadius: BorderRadius.circular(AppRadius.control),
  );
  final textTheme = base.textTheme.copyWith(
    displaySmall: AppTypography.heading.copyWith(color: ink),
    titleLarge: AppTypography.title.copyWith(color: ink),
    bodyLarge: AppTypography.body.copyWith(color: ink),
    bodyMedium: AppTypography.body.copyWith(color: ink),
    bodySmall: AppTypography.caption.copyWith(color: muted),
    labelLarge: AppTypography.label.copyWith(color: ink),
  );
  return base.copyWith(
    textTheme: textTheme,
    appBarTheme: AppBarTheme(
      backgroundColor: canvas,
      foregroundColor: ink,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      scrolledUnderElevation: 0,
      titleTextStyle: textTheme.titleLarge,
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: canvas,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      indicatorColor: surface,
      iconTheme: WidgetStateProperty.resolveWith(
        (states) => IconThemeData(
          color: states.contains(WidgetState.selected) ? accent : muted,
        ),
      ),
      labelTextStyle: WidgetStateProperty.resolveWith(
        (states) => AppTypography.caption.copyWith(
          color: states.contains(WidgetState.selected) ? ink : muted,
          fontWeight: states.contains(WidgetState.selected)
              ? FontWeight.w700
              : FontWeight.w400,
        ),
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: surface,
      border: inputBorder,
      enabledBorder: inputBorder,
      focusedBorder: inputBorder.copyWith(
        borderSide: BorderSide(color: accent, width: 2),
      ),
      contentPadding: const EdgeInsets.all(AppSpacing.fieldInset),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        minimumSize: const Size(AppSpacing.touchTarget, AppSpacing.touchTarget),
        shape: controlShape,
        textStyle: AppTypography.label,
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        minimumSize: const Size(AppSpacing.touchTarget, AppSpacing.touchTarget),
        shape: controlShape,
        side: BorderSide(color: border),
        foregroundColor: ink,
        textStyle: AppTypography.label,
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(
        textStyle: AppTypography.label,
        minimumSize: const Size(AppSpacing.touchTarget, AppSpacing.touchTarget),
      ),
    ),
    iconButtonTheme: IconButtonThemeData(
      style: IconButton.styleFrom(
        minimumSize: const Size(AppSpacing.touchTarget, AppSpacing.touchTarget),
      ),
    ),
    chipTheme: base.chipTheme.copyWith(
      backgroundColor: canvas,
      selectedColor: surface,
      secondarySelectedColor: surface,
      surfaceTintColor: Colors.transparent,
      side: BorderSide(color: border),
      shape: controlShape,
      labelStyle: AppTypography.label.copyWith(color: ink),
      secondaryLabelStyle: AppTypography.label.copyWith(color: ink),
      checkmarkColor: accent,
    ),
    bottomSheetTheme: BottomSheetThemeData(
      backgroundColor: canvas,
      surfaceTintColor: Colors.transparent,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(
          top: Radius.circular(AppRadius.sheet),
        ),
      ),
    ),
    dialogTheme: DialogThemeData(
      backgroundColor: canvas,
      surfaceTintColor: Colors.transparent,
    ),
    popupMenuTheme: PopupMenuThemeData(
      color: canvas,
      surfaceTintColor: Colors.transparent,
    ),
    dividerTheme: DividerThemeData(color: border, thickness: 1),
  );
}

/// Only Swipelate's injected reader UI is styled; the source page is untouched.
/// Use the same tokens rather than maintaining a second palette in reader.js.
String readerOverlayThemeCss() {
  String hex(Color color) =>
      '#${(color.toARGB32() & 0xffffff).toRadixString(16).padLeft(6, '0')}';
  String palette(Color surface, Color ink, Color accent, Color onAccent) =>
      '.sl-translation,.sl-answer{color:${hex(ink)};background:${hex(surface)}}'
      '.sl-translation{border-inline-start-color:${hex(accent)}}'
      '.sl-marker{background:${hex(accent)};color:${hex(onAccent)};'
      'border-color:${hex(surface)}}';
  return '${palette(AppColors.surface, AppColors.ink, AppColors.coralInk, AppColors.canvas)}'
      '@media(prefers-color-scheme:dark){'
      '${palette(AppColors.darkSurface, AppColors.darkInk, AppColors.peach, AppColors.ink)}}';
}
