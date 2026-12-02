import 'package:flutter/widgets.dart';
import 'app_localizations.dart';
import 'app_localizations_vi.dart';

export 'app_localizations.dart';

extension LocalizedContext on BuildContext {
  // Standalone widget hosts may not install the application delegates.
  AppLocalizations get l10n =>
      Localizations.of<AppLocalizations>(this, AppLocalizations) ??
      AppLocalizationsVi();
}

class LocaleSettings extends InheritedWidget {
  const LocaleSettings({
    super.key,
    required this.value,
    required this.onChanged,
    required super.child,
  });
  final String value;
  final Future<void> Function(String) onChanged;

  static LocaleSettings? of(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<LocaleSettings>();

  @override
  bool updateShouldNotify(LocaleSettings oldWidget) => value != oldWidget.value;
}

String? sharedError(AppLocalizations messages, Object? code) => switch (code) {
  null => null,
  'invalid_image' => messages.invalidSharedImage,
  'image_too_large' => messages.sharedImageTooLarge,
  'no_text' => messages.noSharedText,
  'text_too_long' => messages.translationTooLong,
  _ => messages.operationError,
};
