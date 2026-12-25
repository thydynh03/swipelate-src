import '../l10n/localization.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../theme/tokens.dart';

class AppAction extends StatelessWidget {
  const AppAction({
    super.key,
    required this.label,
    required this.icon,
    required this.onPressed,
    this.primary = false,
  });
  final String label;
  final IconData icon;
  final VoidCallback? onPressed;
  final bool primary;

  @override
  Widget build(BuildContext context) {
    final child = Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(icon, size: 20),
        const SizedBox(width: AppSpacing.sm),
        Flexible(child: Text(label, textAlign: TextAlign.center)),
      ],
    );
    return primary
        ? FilledButton(onPressed: onPressed, child: child)
        : OutlinedButton(onPressed: onPressed, child: child);
  }
}

/// Counts Unicode code points, matching the API and Android share limit.
class TranslationLengthFormatter extends TextInputFormatter {
  const TranslationLengthFormatter(this.limit);
  final int limit;
  @override
  TextEditingValue formatEditUpdate(
    TextEditingValue oldValue,
    TextEditingValue newValue,
  ) {
    if (newValue.runesLength <= limit || !newValue.composing.isCollapsed) {
      return newValue;
    }
    final text = String.fromCharCodes(newValue.text.runes.take(limit));
    return TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(offset: text.length),
    );
  }
}

extension on TextEditingValue {
  int get runesLength => text.runes.length;
}

class AppTextInput extends StatelessWidget {
  const AppTextInput({
    super.key,
    required this.controller,
    this.onChanged,
    this.label,
    this.minLines = 3,
    this.limit = 5000,
    this.onClear,
  });
  final TextEditingController controller;

  /// Shows a clear button inside the field when set.
  final VoidCallback? onClear;
  final ValueChanged<String>? onChanged;
  final String? label;
  final int minLines, limit;

  @override
  Widget build(BuildContext context) => TextField(
    controller: controller,
    minLines: minLines,
    maxLines: 8,
    inputFormatters: [TranslationLengthFormatter(limit)],
    onChanged: onChanged,
    decoration: InputDecoration(
      labelText: label ?? context.l10n.textToTranslate,
      hintText: context.l10n.textInputHint,
      alignLabelWithHint: true,
      suffixIcon: onClear == null
          ? null
          : IconButton(
              tooltip: context.l10n.clearText,
              onPressed: onClear,
              icon: const Icon(Icons.close),
            ),
      counterText: '${controller.text.runes.length} / $limit',
      semanticCounterText: context.l10n.characterCount(
        controller.text.runes.length,
        limit,
      ),
    ),
  );
}

enum AppStatusKind { empty, loading, error }

class AppStatus extends StatelessWidget {
  const AppStatus({
    super.key,
    required this.message,
    this.kind = AppStatusKind.empty,
    this.onRetry,
  });
  final String message;
  final AppStatusKind kind;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) => Semantics(
    liveRegion: kind != AppStatusKind.empty,
    child: Padding(
      padding: const EdgeInsets.symmetric(vertical: AppSpacing.lg),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (kind == AppStatusKind.loading) ...[
            LinearProgressIndicator(semanticsLabel: message),
            const SizedBox(height: AppSpacing.sm),
          ],
          Text(
            message,
            style: TextStyle(
              color: kind == AppStatusKind.error
                  ? Theme.of(context).colorScheme.error
                  : Theme.of(context).colorScheme.onSurfaceVariant,
            ),
          ),
          if (onRetry != null)
            TextButton.icon(
              onPressed: onRetry,
              icon: const Icon(Icons.refresh),
              label: Text(context.l10n.retry),
            ),
        ],
      ),
    ),
  );
}

void showAppToast(BuildContext context, String message) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(message)));
}
