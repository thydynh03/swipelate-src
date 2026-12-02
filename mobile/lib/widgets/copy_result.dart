import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'app_components.dart';

Future<void> copyResult(BuildContext context, String text) async {
  try {
    await Clipboard.setData(ClipboardData(text: text));
    if (context.mounted) showAppToast(context, 'Đã sao chép');
  } on Exception {
    if (context.mounted) {
      showAppToast(context, 'Chưa sao chép được. Hãy thử lại.');
    }
  }
}
