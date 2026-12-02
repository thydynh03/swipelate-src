import '../l10n/localization.dart';
import 'dart:async';

import 'package:flutter/material.dart';

import '../services.dart';
import '../theme/tokens.dart';
import 'app_components.dart';

enum _Operation { check, download, delete }

class OfflineSettings extends StatefulWidget {
  const OfflineSettings({super.key, required this.api});
  final SwipelateApi api;

  @override
  State<OfflineSettings> createState() => _OfflineSettingsState();
}

class _OfflineSettingsState extends State<OfflineSettings> {
  bool? _ready;
  _Operation? _operation;
  _Operation _retry = _Operation.check;
  String? _error;

  @override
  void initState() {
    super.initState();
    unawaited(_run(_Operation.check));
  }

  Future<void> _run(_Operation operation) async {
    if (_operation != null) return;
    setState(() {
      _operation = operation;
      _error = null;
    });
    try {
      switch (operation) {
        case _Operation.check:
          break;
        case _Operation.download:
          await widget.api.downloadModels();
        case _Operation.delete:
          await widget.api.deleteModels();
      }
      final ready = await widget.api.modelsReady();
      if (operation != _Operation.check &&
          ready != (operation == _Operation.download)) {
        throw ApiError(widget.api.messages.operationError);
      }
      if (mounted) setState(() => _ready = ready);
    } on Exception {
      if (mounted) {
        setState(() {
          _ready = null;
          _error = switch (operation) {
            _Operation.check => context.l10n.packCheckError,
            _Operation.download => context.l10n.packDownloadRecovery,
            _Operation.delete => context.l10n.packDeleteRecovery,
          };
          _retry = operation;
        });
      }
    } finally {
      if (mounted) setState(() => _operation = null);
    }
  }

  Future<void> _delete() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(context.l10n.deletePackTitle),
        content: Text(context.l10n.deletePackDescription),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: Text(context.l10n.keepPack),
          ),
          TextButton(
            onPressed: () => Navigator.pop(context, true),
            child: Text(context.l10n.deletePack),
          ),
        ],
      ),
    );
    if (confirmed == true && mounted) await _run(_Operation.delete);
  }

  @override
  Widget build(BuildContext context) => SafeArea(
    child: SingleChildScrollView(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.xxl),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (LocaleSettings.of(context) case final settings?) ...[
              DropdownButtonFormField<String>(
                key: ValueKey(settings.value),
                initialValue: settings.value,
                isExpanded: true,
                decoration: InputDecoration(
                  labelText: context.l10n.interfaceLanguage,
                ),
                items: [
                  DropdownMenuItem(
                    value: 'system',
                    child: Text(context.l10n.systemLanguage),
                  ),
                  DropdownMenuItem(
                    value: 'vi',
                    child: Text(context.l10n.nativeVietnamese),
                  ),
                  DropdownMenuItem(
                    value: 'en',
                    child: Text(context.l10n.nativeEnglish),
                  ),
                ],
                onChanged: (value) {
                  if (value != null) unawaited(settings.onChanged(value));
                },
              ),
              const SizedBox(height: AppSpacing.xl),
            ],
            Text(
              context.l10n.offlineTranslation,
              style: Theme.of(context).textTheme.titleLarge,
            ),
            const SizedBox(height: AppSpacing.sm),
            Text(context.l10n.offlineDescription),
            const SizedBox(height: AppSpacing.xl),
            Text(context.l10n.englishVietnamese, style: AppTypography.emphasis),
            const SizedBox(height: AppSpacing.sm),
            // ML Kit documents models as roughly 30 MB. The Flutter plugin
            // exposes neither exact installed size nor byte download progress.
            Text(context.l10n.packSize),
            Text(context.l10n.englishBundled),
            const SizedBox(height: AppSpacing.sm),
            Text(context.l10n.packTechnology),
            if (_operation != null)
              AppStatus(
                message: switch (_operation!) {
                  _Operation.check => context.l10n.checkingPack,
                  _Operation.download => context.l10n.downloadingPack,
                  _Operation.delete => context.l10n.deletingPack,
                },
                kind: AppStatusKind.loading,
              )
            else if (_error != null)
              AppStatus(
                message: _error!,
                kind: AppStatusKind.error,
                onRetry: () => _run(_retry),
              )
            else ...[
              AppStatus(
                message: _ready == true
                    ? context.l10n.packReady
                    : context.l10n.packMissing,
              ),
              if (_ready == true)
                AppAction(
                  label: context.l10n.deleteEnglishVietnamese,
                  icon: Icons.delete_outline,
                  onPressed: _delete,
                )
              else ...[
                Text(context.l10n.wifiRecommendation),
                const SizedBox(height: AppSpacing.md),
                AppAction(
                  label: context.l10n.downloadEnglishVietnamese,
                  icon: Icons.download_outlined,
                  primary: true,
                  onPressed: () => _run(_Operation.download),
                ),
              ],
            ],
          ],
        ),
      ),
    ),
  );
}
