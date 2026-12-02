import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../services.dart';
import '../theme/tokens.dart';
import '../widgets/copy_result.dart';
import '../widgets/language_button.dart';
import '../widgets/translation_attribution.dart';
import '../widgets/app_components.dart';
import '../widgets/offline_notice.dart';

const _sessionKey = 'swipelate_pro_session';
const _tones = {
  'fix': 'Sửa lỗi',
  'polite': 'Lịch sự',
  'professional': 'Chuyên nghiệp',
  'concise': 'Ngắn gọn',
  'friendly': 'Thân thiện',
};

class WritingView extends StatefulWidget {
  const WritingView({
    super.key,
    required this.api,
    required this.languages,
    required this.requestedLanguage,
    required this.active,
    this.replyRequest = 0,
  });
  final SwipelateApi api;
  final Map<String, String> languages;
  final String? requestedLanguage;
  final bool active;
  final int replyRequest;

  @override
  State<WritingView> createState() => _WritingViewState();
}

class _WritingViewState extends State<WritingView> {
  bool get _ios => defaultTargetPlatform == TargetPlatform.iOS;
  final _storage = const FlutterSecureStorage();
  final _email = TextEditingController();
  final _otp = TextEditingController();
  final _promo = TextEditingController();
  List<Json> _changes = [];
  bool _upgradeNeeded = false;
  final _draft = TextEditingController();
  final _result = TextEditingController();
  String? _token, _emailSent, _error, _meaning, _warning;
  Json? _account;
  bool _busy = false, _loadingMeaning = false, _initialized = false;
  bool _hasResult = false;
  bool _vietnameseDraft = true;
  String _language = 'en', _tone = 'polite';
  String _before = '';
  int _meaningGeneration = 0;
  bool _meaningOffline = false;
  int? _remaining;
  bool? _available;

  @override
  void initState() {
    super.initState();
    _language = widget.requestedLanguage ?? 'en';
    if (widget.active) {
      _initialized = true;
      unawaited(_working(_checkAvailability));
    }
  }

  Future<void> _checkAvailability() async {
    final available = await widget.api.mobilePolishAvailable();
    if (!mounted) return;
    setState(() => _available = available);
    if (available) await _restore();
  }

  @override
  void didUpdateWidget(covariant WritingView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if ((widget.replyRequest != oldWidget.replyRequest ||
            widget.requestedLanguage != oldWidget.requestedLanguage) &&
        widget.requestedLanguage != null) {
      _language = widget.requestedLanguage!;
      _clearResult();
    }
    if (widget.active && !_initialized) {
      _initialized = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) unawaited(_working(_checkAvailability));
      });
    }
  }

  Future<void> _restore() async {
    _token = await _storage.read(key: _sessionKey);
    if (_token != null) await _loadAccount();
  }

  Future<void> _loadAccount() async {
    final account = await widget.api.request('/me', token: _token);
    if (!mounted) return;
    setState(() {
      _account = account;
      _remaining = account['remaining'] as int?;
    });
  }

  Future<void> _working(Future<void> Function() action) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
      _upgradeNeeded = false;
    });
    try {
      await action();
    } on ApiError catch (failure) {
      if (failure.status == 401) {
        await _storage.delete(key: _sessionKey);
        if (mounted) {
          setState(() {
            _token = null;
            _account = null;
          });
        }
      }
      if (mounted) {
        setState(() {
          _error = _ios && failure.status == 402
              ? 'Bạn đã dùng hết lượt hiện có.'
              : failure.message;
          _upgradeNeeded = !_ios && failure.status == 402;
        });
      }
    } on Exception {
      if (mounted) {
        setState(() => _error = 'Thao tác chưa hoàn tất. Hãy thử lại.');
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _sendCode() async {
    final email = _email.text.trim();
    if (email.isEmpty) return;
    await widget.api.request('/auth/start', body: {'email': email});
    if (mounted) {
      setState(() {
        _emailSent = email;
        _otp.clear();
      });
    }
  }

  Future<void> _verify() async {
    if (_otp.text.length != 6 || _emailSent == null) return;
    final data = await widget.api.request(
      '/auth/verify',
      body: {
        'email': _emailSent,
        'code': _otp.text,
        'device': Platform.isIOS ? 'Swipelate iOS' : 'Swipelate Android',
      },
    );
    final token = data['token'] as String;
    await _storage.write(key: _sessionKey, value: token);
    if (!mounted) return;
    setState(() {
      _token = token;
      _emailSent = null;
      _otp.clear();
    });
    await _loadAccount();
  }

  Future<void> _logout() async {
    try {
      await widget.api.request('/auth/logout', token: _token, body: {});
    } finally {
      await _storage.delete(key: _sessionKey);
      if (mounted) {
        setState(() {
          _token = null;
          _account = null;
          _remaining = null;
          _clearResult();
        });
      }
    }
  }

  Future<void> _redeem() async {
    final code = _promo.text.trim();
    if (code.isEmpty) return;
    await widget.api.request('/redeem', token: _token, body: {'code': code});
    _promo.clear();
    await _loadAccount();
  }

  void _openUpgrade() {
    if (_ios) return;
    final controller = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..loadRequest(Uri.parse('https://swipelate.com/pricing.html'));
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => Scaffold(
          appBar: AppBar(title: const Text('Swipelate Pro')),
          body: SafeArea(child: WebViewWidget(controller: controller)),
        ),
      ),
    );
  }

  void _clearResult() {
    _changes = [];
    _result.clear();
    _hasResult = false;
    _invalidateMeaning();
    _warning = null;
  }

  void _invalidateMeaning() {
    _meaningGeneration++;
    _meaning = null;
    _loadingMeaning = false;
  }

  Future<void> _polish({bool alternative = false}) async {
    final previous = alternative ? _result.text.trim() : null;
    final draft = _draft.text.trim();
    if (draft.isEmpty) return;
    if (draft.runes.length > 1000) {
      throw const ApiError('Mỗi lần Trau chuốt tối đa 1.000 ký tự.');
    }
    FocusScope.of(context).unfocus();
    final language = _language;
    final fromVietnamese = _vietnameseDraft && language != 'vi';
    final input = fromVietnamese
        ? (await widget.api.translate(
            [draft],
            source: 'vi',
            target: language,
          )).single.text
        : draft;
    if (!mounted || _language != language || _draft.text.trim() != draft) {
      return;
    }
    final Json response;
    try {
      response = await widget.api.request(
        '/v1/mobile/polish',
        token: _token,
        body: {
          'text': input,
          if (previous != null && previous.isNotEmpty) 'previous': previous,
          if (fromVietnamese) 'source': draft,
          'tone': _tone,
          'lang': language,
          'ui': 'vi',
        },
      );
    } on ApiError catch (error) {
      if (error.status != 404) rethrow;
      if (mounted) {
        setState(() {
          _available = false;
          _error = null;
        });
      }
      return;
    }
    if (!mounted) return;
    setState(() {
      _warning = response['warning'] as String?;
      _remaining = response['remaining'] as int? ?? _remaining;
      if (_language == language &&
          _draft.text.trim() == draft &&
          (previous == null || _result.text.trim() == previous)) {
        _invalidateMeaning();
        _changes = (response['changes'] as List? ?? [])
            .whereType<Json>()
            .toList();
        _before = draft;
        _result.text = response['text'] as String;
        _hasResult = true;
      }
    });
    if (_hasResult) await _backTranslate();
  }

  Future<void> _backTranslate() async {
    final text = _result.text.trim();
    if (_language == 'vi' || text.isEmpty || _loadingMeaning) return;
    if (text.runes.length > maxTranslationChars) {
      setState(() => _error = 'Văn bản đối chiếu quá dài.');
      return;
    }
    final generation = ++_meaningGeneration;
    setState(() {
      _loadingMeaning = true;
      _error = null;
    });
    try {
      final translated = await widget.api.translate(
        [text],
        source: _language,
        target: 'vi',
      );
      if (mounted && generation == _meaningGeneration) {
        setState(() {
          _meaning = translated.single.text;
          _meaningOffline = translated.single.offline;
        });
      }
    } on ApiError catch (error) {
      if (mounted && generation == _meaningGeneration) {
        setState(() => _error = error.message);
      }
    } finally {
      if (mounted && generation == _meaningGeneration) {
        setState(() => _loadingMeaning = false);
      }
    }
  }

  @override
  void dispose() {
    _email.dispose();
    _otp.dispose();
    _promo.dispose();
    _draft.dispose();
    _result.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.fromLTRB(
      AppSpacing.xl,
      AppSpacing.xl,
      AppSpacing.xl,
      AppSpacing.xxxl,
    ),
    children: [
      Text('Trau chuốt', style: Theme.of(context).textTheme.displaySmall),
      const SizedBox(height: AppSpacing.sm),
      const Text('Sửa câu và kiểm tra lại nghĩa trước khi trả lời khách.'),
      const SizedBox(height: AppSpacing.xxl),
      if (_available != true)
        AppStatus(
          message: _available == false
              ? 'Trau chuốt trên điện thoại chưa được bật. Bạn vẫn có thể dùng tab Dịch; chưa cần đăng nhập.'
              : _busy
              ? 'Đang kiểm tra dịch vụ trau chuốt…'
              : 'Chưa kiểm tra được dịch vụ trau chuốt.',
          kind: _busy ? AppStatusKind.loading : AppStatusKind.empty,
          onRetry: _busy ? null : () => _working(_checkAvailability),
        )
      else if (_account != null)
        ..._editor(context)
      else if (_token != null)
        FilledButton(
          onPressed: _busy ? null : () => _working(_loadAccount),
          child: const Text('Tải thông tin tài khoản'),
        )
      else
        ..._signIn(),
      if (_busy)
        const Padding(
          padding: EdgeInsets.only(top: AppSpacing.fieldInset),
          child: LinearProgressIndicator(),
        ),
      if (_upgradeNeeded)
        TextButton(
          onPressed: _openUpgrade,
          child: const Text('Hết lượt thử. Xem hướng dẫn nâng cấp Pro'),
        ),
      if (_error != null)
        Padding(
          padding: const EdgeInsets.only(top: AppSpacing.fieldInset),
          child: Text(
            _error!,
            style: TextStyle(color: Theme.of(context).colorScheme.error),
          ),
        ),
    ],
  );

  List<Widget> _signIn() => [
    const Text('Đăng nhập bằng email Swipelate của bạn.'),
    const SizedBox(height: AppSpacing.md),
    TextField(
      controller: _email,
      enabled: !_busy && _emailSent == null,
      keyboardType: TextInputType.emailAddress,
      autofillHints: const [AutofillHints.email],
      decoration: const InputDecoration(labelText: 'Email'),
    ),
    if (_emailSent != null) ...[
      const SizedBox(height: AppSpacing.md),
      TextField(
        controller: _otp,
        enabled: !_busy,
        keyboardType: TextInputType.number,
        autofillHints: const [AutofillHints.oneTimeCode],
        inputFormatters: [
          FilteringTextInputFormatter.digitsOnly,
          LengthLimitingTextInputFormatter(6),
        ],
        decoration: const InputDecoration(labelText: 'Mã 6 chữ số'),
      ),
    ],
    const SizedBox(height: AppSpacing.md),
    FilledButton(
      onPressed: _busy
          ? null
          : () => _working(_emailSent == null ? _sendCode : _verify),
      child: Text(_emailSent == null ? 'Gửi mã đăng nhập' : 'Đăng nhập'),
    ),
    if (_emailSent != null)
      Wrap(
        spacing: AppSpacing.sm,
        children: [
          TextButton(
            onPressed: _busy
                ? null
                : () => setState(() {
                    _emailSent = null;
                    _error = null;
                  }),
            child: const Text('Đổi email'),
          ),
          TextButton(
            onPressed: _busy ? null : () => _working(_sendCode),
            child: const Text('Gửi lại mã'),
          ),
        ],
      ),
  ];

  List<Widget> _editor(BuildContext context) => [
    Wrap(
      spacing: AppSpacing.sm,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        Text(_account!['plan'] == 'pro' ? 'Swipelate Pro' : 'Swipelate'),
        if (_remaining != null) Text('Còn $_remaining lượt'),
        TextButton(
          onPressed: _busy ? null : () => _working(_loadAccount),
          child: const Text('Làm mới tài khoản'),
        ),
        TextButton(
          onPressed: _busy ? null : () => _working(_logout),
          child: const Text('Đăng xuất'),
        ),
      ],
    ),
    for (final field in ['pro_until', 'grace_until'])
      if (DateTime.tryParse(_account![field] as String? ?? '') case final date?)
        Text(
          '${field == 'pro_until' ? 'Pro đến' : 'Gia hạn đến'}: '
          '${date.toLocal().day}/${date.toLocal().month}/${date.toLocal().year}',
        ),
    if (!_ios) ...[
      TextButton(
        onPressed: _openUpgrade,
        child: const Text('Nâng cấp Swipelate Pro'),
      ),
      TextField(
        controller: _promo,
        enabled: !_busy,
        maxLength: 40,
        decoration: const InputDecoration(labelText: 'Mã khuyến mãi'),
      ),
      TextButton(
        onPressed: _busy ? null : () => _working(_redeem),
        child: const Text('Áp dụng mã'),
      ),
    ],
    const SizedBox(height: AppSpacing.compact),
    LanguageButton(
      value: _language,
      options: widget.languages,
      onChanged: (lang) {
        setState(() {
          _language = lang;
          _clearResult();
        });
      },
    ),
    const SizedBox(height: AppSpacing.controlGap),
    if (_language != 'vi') ...[
      Wrap(
        spacing: AppSpacing.sm,
        children: [
          ChoiceChip(
            label: const Text('Nháp tiếng Việt'),
            selected: _vietnameseDraft,
            onSelected: _busy
                ? null
                : (_) => setState(() {
                    _vietnameseDraft = true;
                    _clearResult();
                  }),
          ),
          ChoiceChip(
            label: const Text('Câu ngoại ngữ'),
            selected: !_vietnameseDraft,
            onSelected: _busy
                ? null
                : (_) => setState(() {
                    _vietnameseDraft = false;
                    _clearResult();
                  }),
          ),
        ],
      ),
      const SizedBox(height: AppSpacing.controlGap),
    ],
    TextField(
      controller: _draft,
      minLines: 4,
      maxLines: 8,
      maxLength: 1000,
      onChanged: (_) => setState(_clearResult),
      decoration: const InputDecoration(
        labelText: 'Bản nháp',
        hintText: 'Viết ý bằng tiếng Việt hoặc dán câu cần chỉnh.',
        alignLabelWithHint: true,
      ),
    ),
    const SizedBox(height: AppSpacing.xs),
    const Text('Giọng văn', style: AppTypography.emphasis),
    Wrap(
      spacing: AppSpacing.compact,
      children: [
        for (final tone in _tones.entries)
          ChoiceChip(
            label: Text(tone.value),
            selected: _tone == tone.key,
            onSelected: _busy
                ? null
                : (_) => setState(() {
                    _tone = tone.key;
                    _clearResult();
                  }),
          ),
      ],
    ),
    const SizedBox(height: AppSpacing.controlGap),
    FilledButton(
      onPressed: _busy || _draft.text.trim().isEmpty
          ? null
          : () => _working(_polish),
      child: const Text('Trau chuốt câu'),
    ),
    if (_hasResult) ...[
      const SizedBox(height: AppSpacing.xl),
      Container(
        padding: const EdgeInsets.all(AppSpacing.lg),
        decoration: BoxDecoration(
          color: Theme.of(context).colorScheme.surfaceContainer,
          borderRadius: BorderRadius.circular(AppRadius.card),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('Trước khi trau chuốt', style: AppTypography.emphasis),
            const SizedBox(height: AppSpacing.sm),
            SelectableText(_before),
          ],
        ),
      ),
      const SizedBox(height: AppSpacing.md),
      const Text('Sau khi trau chuốt', style: AppTypography.emphasis),
      const SizedBox(height: AppSpacing.sm),
      TextField(
        controller: _result,
        minLines: 2,
        maxLines: 8,
        onChanged: (_) => setState(() {
          _invalidateMeaning();
          _changes = [];
        }),
        decoration: const InputDecoration(
          labelText: 'Câu trả lời',
          alignLabelWithHint: true,
        ),
      ),
      if (_tone == 'fix')
        for (final change in _changes)
          Padding(
            padding: const EdgeInsets.only(top: AppSpacing.sm),
            child: Text(
              '${change['from']} → ${change['to']}: ${change['why']}',
            ),
          ),
      TextButton(
        onPressed: _busy || _result.text.trim().isEmpty
            ? null
            : () => _working(() => _polish(alternative: true)),
        child: const Text('Viết kiểu khác'),
      ),
      if (_warning?.isNotEmpty == true)
        Padding(
          padding: const EdgeInsets.only(top: AppSpacing.controlGap),
          child: Text(_warning!),
        ),
      if (_meaning != null) ...[
        const SizedBox(height: AppSpacing.md),
        const Text('Nghĩa tiếng Việt', style: AppTypography.emphasis),
        if (_meaningOffline)
          const OfflineNotice()
        else
          const TranslationAttribution(),
        SelectableText(_meaning!),
      ],
      Wrap(
        spacing: AppSpacing.compact,
        children: [
          if (_language != 'vi' && _meaning == null)
            TextButton(
              onPressed: _loadingMeaning ? null : _backTranslate,
              child: Text(
                _loadingMeaning ? 'Đang đối chiếu…' : 'Đối chiếu tiếng Việt',
              ),
            ),
          AppAction(
            label: 'Áp dụng vào bản nháp',
            icon: Icons.check,
            primary: true,
            onPressed:
                _busy ||
                    _result.text.trim().isEmpty ||
                    _result.text.runes.length > 1000
                ? null
                : () {
                    setState(() {
                      _draft.text = _result.text;
                      _vietnameseDraft = _language == 'vi';
                      _clearResult();
                    });
                    showAppToast(context, 'Đã áp dụng vào bản nháp.');
                  },
          ),
          TextButton.icon(
            onPressed: _result.text.trim().isEmpty
                ? null
                : () => copyResult(context, _result.text),
            icon: const Icon(Icons.copy, size: 16),
            label: const Text('Sao chép'),
          ),
        ],
      ),
    ],
  ];
}
