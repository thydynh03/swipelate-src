import 'package:flutter/material.dart';

class TranslationAttribution extends StatelessWidget {
  const TranslationAttribution({super.key});

  @override
  Widget build(BuildContext context) => Image.asset(
    'assets/google-translate.png',
    width: 132,
    alignment: Alignment.centerLeft,
    semanticLabel: 'Powered by Google Translate',
  );
}
