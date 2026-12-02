import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../theme/tokens.dart';
import '../widgets/app_components.dart';
import '../widgets/brand_wordmark.dart';

const onboardingCompletedKey = 'onboarding_completed_v1';

class OnboardingScreen extends StatefulWidget {
  const OnboardingScreen({
    super.key,
    required this.preferences,
    required this.onDone,
  });
  final SharedPreferences preferences;
  final VoidCallback onDone;

  @override
  State<OnboardingScreen> createState() => _OnboardingScreenState();
}

class _OnboardingScreenState extends State<OnboardingScreen> {
  final _pages = PageController();
  int _page = 0;
  bool _saving = false;
  String? _error;

  Future<void> _finish() async {
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      if (!await widget.preferences.setBool(onboardingCompletedKey, true)) {
        throw StateError('preference write failed');
      }
      if (mounted) widget.onDone();
    } catch (_) {
      if (mounted) {
        setState(() {
          _saving = false;
          _error = 'Chưa lưu được lựa chọn. Hãy thử lại.';
        });
      }
    }
  }

  @override
  void dispose() {
    _pages.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    const steps = [
      (
        Icons.translate,
        'Hiểu ngay, ở mọi nơi',
        'Dịch văn bản, đọc trang web và nhận diện chữ trong ảnh với Swipelate.',
      ),
      (
        Icons.touch_app_outlined,
        'Chọn chữ là dịch',
        'Trong ứng dụng khác, bôi đen văn bản rồi chọn Swipelate trong menu. Bạn cũng có thể chia sẻ văn bản hoặc ảnh tới Swipelate.',
      ),
      (
        Icons.download_for_offline_outlined,
        'Sẵn sàng khi mất mạng',
        'Mở Cài đặt để tải gói Anh – Việt khoảng 30 MB khi có mạng. App tự dùng gói đã tải khi dịch trực tuyến không khả dụng.',
      ),
    ];
    return Scaffold(
      appBar: AppBar(
        title: const BrandWordmark(),
        actions: [
          TextButton(
            onPressed: _saving ? null : _finish,
            child: const Text('Bỏ qua'),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            Expanded(
              child: PageView.builder(
                controller: _pages,
                itemCount: steps.length,
                onPageChanged: (page) => setState(() => _page = page),
                itemBuilder: (context, index) {
                  final step = steps[index];
                  return SingleChildScrollView(
                    padding: const EdgeInsets.all(AppSpacing.xl),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const SizedBox(height: AppSpacing.xxl),
                        Icon(
                          step.$1,
                          size: 64,
                          color: Theme.of(context).colorScheme.primary,
                        ),
                        const SizedBox(height: AppSpacing.xxl),
                        Text(
                          step.$2,
                          style: Theme.of(context).textTheme.displaySmall,
                        ),
                        const SizedBox(height: AppSpacing.lg),
                        Text(
                          step.$3,
                          style: Theme.of(context).textTheme.bodyLarge,
                        ),
                      ],
                    ),
                  );
                },
              ),
            ),
            Padding(
              padding: const EdgeInsets.all(AppSpacing.xl),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Semantics(
                    liveRegion: true,
                    child: Text(
                      'Bước ${_page + 1} / 3',
                      textAlign: TextAlign.center,
                    ),
                  ),
                  if (_error != null)
                    AppStatus(
                      message: _error!,
                      kind: AppStatusKind.error,
                      onRetry: _finish,
                    ),
                  const SizedBox(height: AppSpacing.md),
                  AppAction(
                    label: _page == 2 ? 'Bắt đầu' : 'Tiếp tục',
                    icon: _page == 2 ? Icons.check : Icons.arrow_forward,
                    primary: true,
                    onPressed: _saving
                        ? null
                        : () {
                            if (_page == 2) {
                              _finish();
                            } else {
                              _pages.nextPage(
                                duration: const Duration(milliseconds: 250),
                                curve: Curves.easeOut,
                              );
                            }
                          },
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
