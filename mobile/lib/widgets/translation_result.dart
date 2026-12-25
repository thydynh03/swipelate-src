import '../l10n/localization.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../services.dart';
import '../theme/tokens.dart';
import 'copy_result.dart';
import 'translation_attribution.dart';
import 'app_components.dart';
import 'offline_notice.dart';

class TranslationResult extends StatelessWidget {
  const TranslationResult({
    super.key,
    required this.result,
    this.onReply,
    this.onReplace,
    this.bookmark,
    this.compact = false,
  });
  final Translation result;
  final ValueChanged<String>? onReply;
  final VoidCallback? onReplace;
  final Widget? bookmark;
  final bool compact;

  Future<void> _action(BuildContext context, String method) async {
    try {
      await bridge.invokeMethod<void>(method, {
        'text': result.text,
        'language': result.target,
        'chooserTitle': context.l10n.shareTranslation,
      });
    } on PlatformException catch (e) {
      if (context.mounted) {
        showAppToast(context, switch (e.code) {
          'busy' => context.l10n.speechBusy,
          'language' => context.l10n.speechLanguage,
          'speech' => context.l10n.speechError,
          'readonly' => context.l10n.readOnly,
          _ => context.l10n.nativeActionError,
        });
      }
    } on MissingPluginException {
      if (context.mounted) {
        showAppToast(context, context.l10n.androidOnly);
      }
    }
  }

  @override
  Widget build(BuildContext context) => Container(
    margin: const EdgeInsets.only(bottom: AppSpacing.fieldInset),
    padding: const EdgeInsets.fromLTRB(
      AppSpacing.lg,
      AppSpacing.fieldInset,
      AppSpacing.lg,
      AppSpacing.sm,
    ),
    decoration: BoxDecoration(
      color: Theme.of(context).colorScheme.surfaceContainer,
      borderRadius: BorderRadius.circular(AppRadius.card),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          result.offline
              ? context.l10n.offlineResult
              : context.l10n.translation,
          style: AppTypography.emphasis,
        ),
        const SizedBox(height: AppSpacing.compact),
        SelectableText(result.text, style: AppTypography.result),
        const SizedBox(height: AppSpacing.xs),
        if (!result.offline) const TranslationAttribution(),
        if (result.offline) const OfflineNotice(),
        Wrap(
          spacing: AppSpacing.compact,
          children: [
            TextButton.icon(
              onPressed: () => copyResult(context, result.text),
              icon: const Icon(Icons.copy, size: 16),
              label: Text(context.l10n.copy),
            ),
            if (onReplace != null)
              TextButton.icon(
                onPressed: onReplace,
                icon: const Icon(Icons.find_replace),
                label: Text(context.l10n.replace),
              ),
            if (!compact)
              TextButton.icon(
                onPressed: () => _action(context, 'shareText'),
                icon: const Icon(Icons.share_outlined),
                label: Text(context.l10n.share),
              ),
            if (!compact)
              TextButton.icon(
                onPressed: () => _action(context, 'speakText'),
                icon: const Icon(Icons.volume_up_outlined),
                label: Text(context.l10n.listen),
              ),
            if (onReply != null)
              TextButton.icon(
                onPressed: () => onReply!(
                  result.source.isEmpty || result.source == 'vi'
                      ? 'en'
                      : result.source,
                ),
                icon: const Icon(Icons.edit_outlined, size: 16),
                label: Text(context.l10n.composeReply),
              ),
            ?bookmark,
          ],
        ),
      ],
    ),
  );
}
