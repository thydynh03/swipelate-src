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
    this.compact = false,
  });
  final Translation result;
  final ValueChanged<String>? onReply;
  final VoidCallback? onReplace;
  final bool compact;

  Future<void> _action(BuildContext context, String method) async {
    try {
      await bridge.invokeMethod<void>(method, {
        'text': result.text,
        'language': result.target,
      });
    } on PlatformException catch (e) {
      if (context.mounted) {
        showAppToast(context, e.message ?? 'Chưa thực hiện được. Hãy thử lại.');
      }
    } on MissingPluginException {
      if (context.mounted) {
        showAppToast(context, 'Thao tác này hiện hỗ trợ trên Android.');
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
          result.offline ? 'Bản dịch ngoại tuyến' : 'Bản dịch',
          style: AppTypography.emphasis,
        ),
        const SizedBox(height: AppSpacing.compact),
        if (!result.offline) const TranslationAttribution(),
        if (result.offline) const OfflineNotice(),
        SelectableText(result.text, style: AppTypography.result),
        Wrap(
          spacing: AppSpacing.compact,
          children: [
            TextButton.icon(
              onPressed: () => copyResult(context, result.text),
              icon: const Icon(Icons.copy, size: 16),
              label: const Text('Sao chép'),
            ),
            if (onReplace != null)
              TextButton.icon(
                onPressed: onReplace,
                icon: const Icon(Icons.find_replace),
                label: const Text('Thay thế'),
              ),
            if (!compact)
              TextButton.icon(
                onPressed: () => _action(context, 'shareText'),
                icon: const Icon(Icons.share_outlined),
                label: const Text('Chia sẻ'),
              ),
            if (!compact)
              TextButton.icon(
                onPressed: () => _action(context, 'speakText'),
                icon: const Icon(Icons.volume_up_outlined),
                label: const Text('Nghe đọc'),
              ),
            if (onReply != null)
              TextButton.icon(
                onPressed: () => onReply!(
                  result.source.isEmpty || result.source == 'vi'
                      ? 'en'
                      : result.source,
                ),
                icon: const Icon(Icons.edit_outlined, size: 16),
                label: const Text('Soạn phản hồi'),
              ),
          ],
        ),
      ],
    ),
  );
}
