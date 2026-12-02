import 'dart:async';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../services.dart';
import '../services/translation_session.dart';
import '../theme/tokens.dart';
import '../widgets/app_components.dart';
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
    this.imagePicker,
  });
  final SwipelateApi api;
  final Map<String, String> languages;
  final Json? shared;
  final ValueChanged<String> onReply;
  final SharedPreferences preferences;
  final ImagePicker? imagePicker;
  @override
  State<TranslateView> createState() => _TranslateViewState();
}

class _TranslateViewState extends State<TranslateView>
    with WidgetsBindingObserver {
  final _input = TextEditingController();
  TextEditingValue _lastEdit = TextEditingValue.empty;
  late final _picker = widget.imagePicker ?? ImagePicker();
  late final _session = TranslationSession(widget.api, widget.preferences);
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _session.addListener(_update);
    _input.addListener(_inputChanged);
    if (Platform.isAndroid) unawaited(_recoverImage());
    if (widget.shared != null) _receive(widget.shared!);
  }

  void _update() {
    if (mounted) setState(() {});
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) unawaited(_session.reloadHistory());
  }

  @override
  void didUpdateWidget(covariant TranslateView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.shared != oldWidget.shared && widget.shared != null) {
      _receive(widget.shared!);
    }
  }

  void _receive(Json shared) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      if (shared['image'] case final String path) {
        unawaited(_image(path, shared: true));
      } else if (shared['text'] case final String text) {
        _changed(text);
        unawaited(_session.translate());
      } else if (shared['error'] case final String error) {
        showAppToast(context, error);
      }
    });
  }

  Future<void> _recoverImage() async {
    try {
      final result = await _picker.retrieveLostData();
      if (mounted && result.files?.isNotEmpty == true) {
        await _image(result.files!.first.path);
      }
    } on Exception {
      /* A new pick remains available after recreation. */
    }
  }

  void _syncInput() {
    _lastEdit = TextEditingValue(
      text: _session.input,
      selection: TextSelection.collapsed(offset: _session.input.length),
    );
    _input.value = _lastEdit;
  }

  void _inputChanged() {
    final value = _input.value;
    if (value.text == _lastEdit.text &&
        value.composing == _lastEdit.composing) {
      return;
    }
    _lastEdit = value;
    // IMEs can commit a composition without changing its text. onChanged alone
    // misses that commit and would leave the final word untranslated.
    _session.edit(value.text, composing: !value.composing.isCollapsed);
  }

  void _changed(String text) {
    _session.edit(text);
    _syncInput();
  }

  Future<void> _paste() async {
    try {
      final clip = await Clipboard.getData(Clipboard.kTextPlain);
      if (!mounted) return;
      if (clip?.text case final String text) {
        if (text.runes.length > maxTranslationChars) {
          showAppToast(
            context,
            'Đoạn văn bản vượt 5.000 ký tự. Hãy chia nhỏ trước khi dán.',
          );
        } else {
          _changed(text);
        }
      } else {
        showAppToast(context, 'Bộ nhớ tạm chưa có văn bản.');
      }
    } on Exception {
      if (mounted) showAppToast(context, 'Chưa đọc được bộ nhớ tạm.');
    }
  }

  Future<void> _image(String path, {bool shared = false}) async {
    try {
      final result = await showModalBottomSheet<String>(
        context: context,
        isScrollControlled: true,
        useSafeArea: true,
        builder: (_) => PhotoSheet(
          path: path,
          api: widget.api,
          source: _session.source,
          target: _session.target,
        ),
      );
      if (result != null && mounted) {
        _changed(result);
        await _session.translate();
      }
    } finally {
      if (shared) {
        await File(path).delete().catchError((Object _) => File(path));
      }
    }
  }

  Future<void> _pick([ImageSource source = ImageSource.gallery]) async {
    try {
      final file = await _picker.pickImage(
        source: source,
        maxWidth: 2400,
        maxHeight: 3600,
      );
      if (file != null && mounted) await _image(file.path);
    } on PlatformException catch (error) {
      if (mounted) {
        showAppToast(
          context,
          source == ImageSource.camera &&
                  {
                    'camera_access_denied',
                    'camera_access_denied_without_prompt',
                    'camera_access_restricted',
                  }.contains(error.code)
              ? 'Chưa có quyền camera. Mở Cài đặt hệ thống > Swipelate > Quyền để cho phép camera, hoặc chọn ảnh từ thư viện.'
              : 'Không mở được ảnh. Hãy chọn lại.',
        );
      }
    } on Exception {
      if (mounted) showAppToast(context, 'Không mở được ảnh. Hãy chọn lại.');
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _session.removeListener(_update);
    _session.dispose();
    _input.removeListener(_inputChanged);
    _input.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final result = _session.result;
    return ListView(
      padding: const EdgeInsets.fromLTRB(
        AppSpacing.xl,
        AppSpacing.sectionInset,
        AppSpacing.xl,
        AppSpacing.xxl,
      ),
      children: [
        Text('Dịch nhanh', style: Theme.of(context).textTheme.displaySmall),
        const SizedBox(height: AppSpacing.sm),
        const Text('Gõ hoặc dán văn bản. Bản dịch tự hiện khi bạn ngừng gõ.'),
        const SizedBox(height: AppSpacing.lg),
        LanguageBar(
          source: _session.source,
          target: _session.target,
          options: widget.languages,
          recent: _session.recentLanguages,
          onSource: (v) => _session.language(from: v),
          onTarget: (v) => _session.language(to: v),
          onSwap: _session.canSwap
              ? () {
                  _session.swap();
                  _syncInput();
                }
              : null,
        ),
        const SizedBox(height: AppSpacing.lg),
        AppTextInput(controller: _input),
        const SizedBox(height: AppSpacing.sm),
        Wrap(
          spacing: AppSpacing.sm,
          runSpacing: AppSpacing.sm,
          children: [
            AppAction(
              label: 'Dán',
              icon: Icons.content_paste,
              onPressed: _paste,
            ),
            AppAction(
              label: 'Chọn ảnh',
              icon: Icons.image_outlined,
              onPressed: () => _pick(),
            ),
            AppAction(
              label: 'Chụp ảnh',
              icon: Icons.camera_alt_outlined,
              onPressed: () => _pick(ImageSource.camera),
            ),
            if (_session.input.isNotEmpty)
              IconButton(
                tooltip: 'Xóa văn bản',
                onPressed: () => _changed(''),
                icon: const Icon(Icons.close),
              ),
          ],
        ),
        const SizedBox(height: AppSpacing.sm),
        AppAction(
          label: 'Dịch với Google',
          icon: Icons.translate,
          primary: true,
          onPressed: _session.busy || _session.input.trim().isEmpty
              ? null
              : () {
                  FocusScope.of(context).unfocus();
                  unawaited(_session.translate());
                },
        ),
        if (_session.busy)
          const AppStatus(message: 'Đang dịch…', kind: AppStatusKind.loading),
        if (_session.error != null)
          AppStatus(
            message: _session.error!,
            kind: AppStatusKind.error,
            onRetry: _session.input.runes.length <= maxTranslationChars
                ? _session.translate
                : null,
          ),
        if (result != null) ...[
          const SizedBox(height: AppSpacing.lg),
          TranslationResult(result: result, onReply: widget.onReply),
        ],
        if (_session.input.isEmpty)
          const AppStatus(
            message:
                'Bạn cũng có thể chọn chữ trong ứng dụng khác rồi chọn Swipelate để dịch ngay.',
          ),
        if (_session.history.isNotEmpty) ...[
          const SizedBox(height: AppSpacing.lg),
          Row(
            children: [
              Expanded(
                child: Text(
                  'Gần đây',
                  style: Theme.of(context).textTheme.titleLarge,
                ),
              ),
              IconButton(
                tooltip: 'Xóa lịch sử dịch',
                icon: const Icon(Icons.delete_outline),
                onPressed: _session.clearHistory,
              ),
            ],
          ),
          const Text('Chỉ lưu trên thiết bị này.'),
          for (final entry in _session.history.take(5))
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(
                entry.input,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
              ),
              subtitle: Text(
                '${widget.languages[entry.result.source] ?? entry.result.source} → '
                '${widget.languages[entry.result.target] ?? entry.result.target}',
              ),
              trailing: const Icon(Icons.history),
              onTap: () {
                _session.restore(entry);
                _syncInput();
              },
            ),
        ],
      ],
    );
  }
}
