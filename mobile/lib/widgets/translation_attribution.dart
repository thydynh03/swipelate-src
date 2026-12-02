import '../l10n/localization.dart';
import 'package:flutter/material.dart';
import '../theme/tokens.dart';

class TranslationAttribution extends StatelessWidget {
  const TranslationAttribution({super.key});

  @override
  Widget build(BuildContext context) => Container(
    // The bundled attribution artwork has dark lettering. Keep its original
    // colors readable on both themes instead of tinting the Google logo.
    color: AppColors.surface,
    padding: const EdgeInsets.all(AppSpacing.xs),
    child: Image.asset(
      'assets/google-translate.png',
      width: 132,
      alignment: Alignment.centerLeft,
      semanticLabel: context.l10n.translationAttribution,
    ),
  );
}
