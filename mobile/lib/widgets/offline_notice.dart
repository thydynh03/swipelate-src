import '../l10n/localization.dart';
import 'package:flutter/material.dart';

import '../theme/tokens.dart';

/// Kept with the result, so the fallback stays visible after a toast would fade.
class OfflineNotice extends StatelessWidget {
  const OfflineNotice({super.key});

  @override
  Widget build(BuildContext context) => Semantics(
    liveRegion: true,
    child: Padding(
      padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
      child: Text(
        context.l10n.offlineNotice,
        style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant),
      ),
    ),
  );
}
