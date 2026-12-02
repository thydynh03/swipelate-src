import 'dart:async';

import 'package:flutter/material.dart';

import '../services.dart';
import '../theme/tokens.dart';

class OfflineSettings extends StatefulWidget {
  const OfflineSettings({super.key, required this.api});
  final SwipelateApi api;

  @override
  State<OfflineSettings> createState() => _OfflineSettingsState();
}

class _OfflineSettingsState extends State<OfflineSettings> {
  bool _ready = false, _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    unawaited(_check());
  }

  Future<void> _check({bool download = false}) async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      if (download) await widget.api.downloadModels();
      final ready = await widget.api.modelsReady();
      if (mounted) setState(() => _ready = ready);
    } on Exception {
      if (mounted) {
        setState(() => _error = 'Không tìm được gói offline. Hãy thử lại.');
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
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
            Text(
              'Dịch ngoại tuyến',
              style: Theme.of(context).textTheme.titleLarge,
            ),
            const SizedBox(height: AppSpacing.compact),
            const Text(
              'Tải gói Anh – Việt để dịch hai chiều trong app khi mất mạng. Bản dịch sử dụng công nghệ Google.',
            ),
            if (_error != null) Text(_error!),
            const SizedBox(height: AppSpacing.lg),
            if (_loading)
              const LinearProgressIndicator()
            else if (_ready)
              const Text('Gói Anh – Việt đã sẵn sàng.')
            else
              FilledButton.icon(
                onPressed: () => _check(download: true),
                icon: const Icon(Icons.download),
                label: const Text('Tải gói Anh – Việt'),
              ),
          ],
        ),
      ),
    ),
  );
}
