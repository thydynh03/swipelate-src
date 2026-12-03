import 'package:flutter/material.dart';

import '../l10n/localization.dart';
import '../services.dart';
import '../services/vocab_store.dart';
import 'app_components.dart';

class VocabBookmark extends StatelessWidget {
  const VocabBookmark({
    super.key,
    required this.store,
    required this.front,
    required this.translation,
  });

  final VocabStore store;
  final String front;
  final Translation translation;

  @override
  Widget build(BuildContext context) {
    if (!VocabCard.canSave(front, translation)) return const SizedBox.shrink();
    return ListenableBuilder(
      listenable: store,
      builder: (context, _) {
        final saved = store.saved(front, translation.target);
        return TextButton.icon(
          onPressed: () async {
            try {
              await store.toggle(front, translation, context.l10n.vocabFull);
            } on ApiError catch (error) {
              if (context.mounted) showAppToast(context, error.message);
            } on Object {
              if (context.mounted) {
                showAppToast(context, context.l10n.vocabLocalError);
              }
            }
          },
          icon: Icon(saved ? Icons.bookmark : Icons.bookmark_border),
          label: Text(
            saved ? context.l10n.vocabUnsave : context.l10n.vocabSave,
          ),
        );
      },
    );
  }
}
