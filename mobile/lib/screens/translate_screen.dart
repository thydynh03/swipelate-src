import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../services.dart';
import '../theme/tokens.dart';
import '../widgets/language_button.dart';
import '../widgets/photo_sheet.dart';
import '../widgets/translation_result.dart';

class TranslateView extends StatefulWidget {
  const TranslateView({
    super.key,
    required this.api,
    required this.languages,
    required this.shared,
    required this.onReply,
    required this.preferences,
  });
  final SwipelateApi api;
  final Map<String, String> languages;
  final Json? shared;
  final ValueChanged<String> onReply;
  final SharedPreferences preferences;

  @override
  State<TranslateView> createState() => _TranslateViewState();
}

class _TranslateViewState extends State<TranslateView> {
  final _input = TextEditingController();
  final _picker = ImagePicker();
  Translation? _translation;
  String _source = 'auto', _target = 'auto';
  String? _error;
  bool _busy = false;
  int _request = 0;

  @override
  void didUpdateWidget(covariant TranslateView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.shared != oldWidget.shared && widget.shared != null) {
      final shared = widget.shared!;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted || widget.shared != shared) return;
        final path = shared['image'] as String?;
        if (path != null) {
          unawaited(_image(path, shared: true));
        } else if (shared['text'] case final String text) {
          _changed(text);
          unawaited(_run());
        } else if (shared['error'] case final String error) {
          setState(() => _error = error);
        }
      });
    }
  }

  @override
  void initState() {
    super.initState();
    if (Platform.isAndroid) unawaited(_recoverImage());
  }

  Future<void> _recoverImage() async {
    try {
      final result = await _picker.retrieveLostData();
      if (mounted && result.files?.isNotEmpty == true) {
        await _image(result.files!.first.path);
      }
    } on Exception {
      // A new pick remains available after recreation.
    }
  }

  void _changed(String text) {
    _input.value = TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(offset: text.length),
    );
    _invalidate();
  }

  void _invalidate() {
    setState(() {
      _request++;
      _busy = false;
      _translation = null;
      _error = null;
    });
  }

  Future<void> _run() async {
    final text = _input.text.trim();
    if (text.isEmpty) return;
    if (text.runes.length > maxTranslationChars) {
      setState(() => _error = 'Mỗi lần dịch tối đa 5.000 ký tự.');
      return;
    }
    FocusScope.of(context).unfocus();
    final request = ++_request;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final results = await widget.api.translate(
        [text],
        source: _source,
        target: _target,
      );
      if (mounted && request == _request) {
        setState(() => _translation = results.single);
      }
    } on ApiError catch (error) {
      if (mounted && request == _request) {
        setState(() => _error = error.message);
      }
    } finally {
      if (mounted && request == _request) setState(() => _busy = false);
    }
  }

  Future<void> _image(String path, {bool shared = false}) async {
    try {
      final result = await showModalBottomSheet<String>(
        context: context,
        isScrollControlled: true,
        useSafeArea: true,
        builder: (_) => PhotoSheet(path: path),
      );
      if (result != null && mounted) {
        _changed(result);
        await _run();
      }
    } finally {
      if (shared) {
        await File(path).delete().catchError((Object _) => File(path));
      }
    }
  }

  Future<void> _pick() async {
    try {
      final file = await _picker.pickImage(
        source: ImageSource.gallery,
        maxWidth: 2400,
        maxHeight: 3600,
      );
      if (file != null && mounted) await _image(file.path);
    } on Exception {
      if (mounted) setState(() => _error = 'Không mở được ảnh. Hãy chọn lại.');
    }
  }

  Future<void> _help() async {
    await widget.preferences.setBool('share_hint', true);
    if (!mounted) return;
    setState(() {});
    await showModalBottomSheet<void>(
      context: context,
      builder: (context) => const SafeArea(
        child: Padding(
          padding: EdgeInsets.all(AppSpacing.xxl),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('Dịch từ ứng dụng khác', style: AppTypography.title),
              SizedBox(height: AppSpacing.md),
              Text(
                'Chọn chữ hoặc chụp màn hình. Trong menu Chia sẻ, chọn Dịch với Swipelate. Với văn bản đã sao chép, bạn cũng có thể dùng nút Dán.',
              ),
            ],
          ),
        ),
      ),
    );
  }

  @override
  void dispose() {
    _input.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final quick = widget.shared != null;
    final result = _translation;
    final languages = widget.languages;
    return ListView(
      padding: const EdgeInsets.fromLTRB(
        AppSpacing.xl,
        AppSpacing.sectionInset,
        AppSpacing.xl,
        AppSpacing.xxl,
      ),
      children: [
        if (!quick) ...[
          Text('Dịch nhanh', style: Theme.of(context).textTheme.displaySmall),
          const SizedBox(height: AppSpacing.sm),
          const Text('Dán văn bản hoặc chọn ảnh để dịch.'),
          const SizedBox(height: AppSpacing.xxl),
        ],
        if (quick && result != null)
          TranslationResult(result: result, onReply: widget.onReply),
        if (quick && _busy)
          const Padding(
            padding: EdgeInsets.only(bottom: AppSpacing.md),
            child: LinearProgressIndicator(),
          ),
        Row(
          children: [
            Expanded(
              child: LanguageButton(
                value: _source,
                options: {'auto': 'Tự nhận diện', ...languages},
                onChanged: (lang) {
                  setState(() => _source = lang);
                  _invalidate();
                },
              ),
            ),
            const Padding(
              padding: EdgeInsets.symmetric(horizontal: AppSpacing.sm),
              child: Icon(Icons.arrow_forward, size: 16),
            ),
            Expanded(
              child: LanguageButton(
                value: _target,
                options: {'auto': 'Việt / Anh', ...languages},
                onChanged: (lang) {
                  setState(() => _target = lang);
                  _invalidate();
                },
              ),
            ),
          ],
        ),
        const SizedBox(height: AppSpacing.controlGap),
        TextField(
          controller: _input,
          minLines: quick ? 2 : 4,
          maxLines: 10,
          onChanged: (_) => _invalidate(),
          decoration: InputDecoration(
            hintText: 'Nhập hoặc dán văn bản',
            labelText: quick && result != null ? 'Văn bản gốc' : null,
            alignLabelWithHint: true,
          ),
        ),
        const SizedBox(height: AppSpacing.md),
        Row(
          children: [
            Expanded(
              child: OutlinedButton.icon(
                onPressed: () async {
                  final clip = await Clipboard.getData(Clipboard.kTextPlain);
                  if (!mounted) return;
                  if (clip?.text case final String text) {
                    _changed(text);
                  } else {
                    setState(() => _error = 'Bộ nhớ tạm chưa có văn bản.');
                  }
                },
                icon: const Icon(Icons.content_paste, size: 18),
                label: const Text('Dán'),
              ),
            ),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
              child: OutlinedButton.icon(
                onPressed: _pick,
                icon: const Icon(Icons.image_outlined, size: 18),
                label: const Text('Chọn ảnh'),
              ),
            ),
          ],
        ),
        const SizedBox(height: AppSpacing.controlGap),
        FilledButton.icon(
          onPressed: _busy ? null : _run,
          icon: const Icon(Icons.translate, size: 18),
          label: Text(_busy ? 'Đang dịch…' : 'Dịch với Google'),
        ),
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(top: AppSpacing.controlGap),
            child: Text(
              _error!,
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
          ),
        if (!quick && result != null) ...[
          const SizedBox(height: AppSpacing.sectionInset),
          TranslationResult(result: result, onReply: widget.onReply),
        ],
        if (!quick && widget.preferences.getBool('share_hint') != true) ...[
          const SizedBox(height: AppSpacing.lg),
          TextButton.icon(
            onPressed: _help,
            icon: const Icon(Icons.ios_share, size: 18),
            label: const Text('Cách dịch từ ứng dụng khác'),
          ),
        ],
      ],
    );
  }
}
