import '../l10n/localization.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'app_components.dart';

Future<void> copyResult(BuildContext context, String text) async {
  try {
    await Clipboard.setData(ClipboardData(text: text));
    if (context.mounted) showAppToast(context, context.l10n.copied);
  } on Exception {
    if (context.mounted) {
      showAppToast(context, context.l10n.copyError);
    }
  }
}
