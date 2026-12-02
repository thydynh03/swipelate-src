import 'package:flutter/material.dart';

import '../services.dart';
import '../theme/tokens.dart';
import 'copy_result.dart';
import 'translation_attribution.dart';

class TranslationResult extends StatelessWidget {
  const TranslationResult({
    super.key,
    required this.result,
    required this.onReply,
  });
  final Translation result;
  final ValueChanged<String> onReply;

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
        const TranslationAttribution(),
        SelectableText(result.text, style: AppTypography.result),
        Wrap(
          spacing: AppSpacing.compact,
          children: [
            TextButton.icon(
              onPressed: () => copyResult(context, result.text),
              icon: const Icon(Icons.copy, size: 16),
              label: const Text('Sao chép'),
            ),
            TextButton.icon(
              onPressed: () => onReply(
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
