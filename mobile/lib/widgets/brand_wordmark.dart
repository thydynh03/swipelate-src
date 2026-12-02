import 'package:flutter/material.dart';

import '../theme/tokens.dart';

class BrandWordmark extends StatelessWidget {
  const BrandWordmark({super.key});

  @override
  Widget build(BuildContext context) => const Row(
    children: [
      DecoratedBox(
        decoration: BoxDecoration(
          color: AppColors.coral,
          borderRadius: BorderRadius.all(Radius.circular(AppRadius.small)),
        ),
        child: Padding(
          padding: EdgeInsets.all(AppSpacing.sm),
          child: Icon(Icons.translate, color: AppColors.ink, size: 20),
        ),
      ),
      SizedBox(width: AppSpacing.sm),
      Text('Swipelate', style: AppTypography.wordmark),
    ],
  );
}
