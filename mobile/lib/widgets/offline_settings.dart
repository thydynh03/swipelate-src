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
        throw const ApiError('Thao tác chưa hoàn tất. Hãy thử lại.');
      }
      if (mounted) setState(() => _ready = ready);
    } on Exception {
      if (mounted) {
        setState(() {
          _ready = null;
          _error = switch (operation) {
            _Operation.check => 'Chưa kiểm tra được gói ngôn ngữ. Hãy thử lại.',
            _Operation.download =>
              'Chưa tải được gói. Kiểm tra kết nối và dung lượng trống rồi thử lại.',
            _Operation.delete => 'Chưa xóa được gói. Hãy thử lại.',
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
        title: const Text('Xóa gói Anh – Việt?'),
        content: const Text(
          'Bạn sẽ cần tải lại gói khi có mạng để dịch ngoại tuyến. Dịch trực tuyến vẫn dùng được.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Giữ lại'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Xóa gói'),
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
            Text(
              'Dịch ngoại tuyến',
              style: Theme.of(context).textTheme.titleLarge,
            ),
            const SizedBox(height: AppSpacing.sm),
            const Text(
              'App ưu tiên dịch trực tuyến. Khi không kết nối được dịch vụ, app tự dùng gói đã tải và báo trên bản dịch.',
            ),
            const SizedBox(height: AppSpacing.xl),
            const Text('Anh – Việt', style: AppTypography.emphasis),
            const SizedBox(height: AppSpacing.sm),
            // ML Kit documents models as roughly 30 MB. The Flutter plugin
            // exposes neither exact installed size nor byte download progress.
            const Text('Khoảng 30 MB · Dịch hai chiều'),
            const Text('Tiếng Anh có sẵn; chỉ cần tải gói tiếng Việt.'),
            const SizedBox(height: AppSpacing.sm),
            const Text('Công nghệ Google. Dung lượng thực tế có thể thay đổi.'),
            if (_operation != null)
              AppStatus(
                message: switch (_operation!) {
                  _Operation.check => 'Đang kiểm tra gói ngôn ngữ…',
                  _Operation.download => 'Đang tải gói Anh – Việt…',
                  _Operation.delete => 'Đang xóa gói Anh – Việt…',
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
                    ? 'Đã tải · Sẵn sàng ngoại tuyến'
                    : 'Chưa tải',
              ),
              if (_ready == true)
                AppAction(
                  label: 'Xóa gói Anh – Việt',
                  icon: Icons.delete_outline,
                  onPressed: _delete,
                )
              else ...[
                const Text(
                  'Nên tải qua Wi-Fi. Nếu dùng dữ liệu di động, nhà mạng có thể tính phí.',
                ),
                const SizedBox(height: AppSpacing.md),
                AppAction(
                  label: 'Tải gói Anh – Việt',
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
