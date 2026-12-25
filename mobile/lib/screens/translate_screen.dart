import '../l10n/localization.dart';
import 'dart:async';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../services.dart';
import '../services/translation_session.dart';
import '../services/vocab_store.dart';
import '../theme/tokens.dart';
import '../widgets/app_components.dart';
import '../widgets/language_button.dart';
import '../widgets/photo_sheet.dart';
import '../widgets/translation_result.dart';
import '../widgets/vocab_bookmark.dart';

class TranslateView extends StatefulWidget {
  const TranslateView({
    super.key,
    required this.api,
    required this.languages,
    required this.shared,
    required this.onReply,
    required this.preferences,
    this.imagePicker,
    this.vocab,
    this.preferredTarget,
    this.onPreferredTargetChanged,
  });
  final SwipelateApi api;
  final Map<String, String> languages;
  final Json? shared;
  final ValueChanged<String> onReply;
  final SharedPreferences preferences;
  final ImagePicker? imagePicker;
  final VocabStore? vocab;
  final String? preferredTarget;
  final ValueChanged<String>? onPreferredTargetChanged;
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
    _session.target = widget.preferredTarget ?? 'auto';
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
    if (widget.preferredTarget != oldWidget.preferredTarget &&
        widget.preferredTarget != _session.target) {
      _session.language(to: widget.preferredTarget ?? 'auto');
    }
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
        showAppToast(context, sharedError(context.l10n, error)!);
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
          showAppToast(context, context.l10n.pasteTooLong);
        } else {
          _changed(text);
        }
      } else {
        showAppToast(context, context.l10n.clipboardEmpty);
      }
    } on Exception {
      if (mounted) showAppToast(context, context.l10n.clipboardReadError);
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
              ? context.l10n.cameraDenied
              : context.l10n.imagePickError,
        );
      }
    } on Exception {
      if (mounted) showAppToast(context, context.l10n.imagePickError);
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
    // Language and text sit at the top; capture actions stay within thumb reach
    // at the bottom, right above the keyboard while typing.
    return Column(
      children: [
        Expanded(child: _content(context, result)),
        _CaptureBar(
          onPaste: _paste,
          onGallery: () => _pick(),
          onCamera: () => _pick(ImageSource.camera),
        ),
      ],
    );
  }

  Widget _content(BuildContext context, Translation? result) {
    return ListView(
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      padding: const EdgeInsets.fromLTRB(
        AppSpacing.lg,
        AppSpacing.sm,
        AppSpacing.lg,
        AppSpacing.lg,
      ),
      children: [
        LanguageBar(
          source: _session.source,
          target: _session.target,
          options: widget.languages,
          recent: _session.recentLanguages,
          onSource: (v) => _session.language(from: v),
          onTarget: (v) {
            _session.language(to: v);
            widget.onPreferredTargetChanged?.call(v);
          },
          onSwap: _session.canSwap
              ? () {
                  unawaited(HapticFeedback.selectionClick());
                  _session.swap();
                  _syncInput();
                }
              : null,
        ),
        const SizedBox(height: AppSpacing.md),
        AppTextInput(
          controller: _input,
          onClear: _session.input.isEmpty ? null : () => _changed(''),
        ),
        if (_session.busy)
          AppStatus(
            message: context.l10n.translating,
            kind: AppStatusKind.loading,
          ),
        if (_session.error != null)
          AppStatus(
            message: _session.error!,
            kind: AppStatusKind.error,
            onRetry: _session.input.runes.length <= maxTranslationChars
                ? _session.translate
                : null,
          ),
        if (result != null) ...[
          const SizedBox(height: AppSpacing.md),
          TranslationResult(
            result: result,
            onReply: widget.onReply,
            bookmark: widget.vocab == null
                ? null
                : VocabBookmark(
                    store: widget.vocab!,
                    front: _session.input,
                    translation: result,
                  ),
          ),
        ],
        if (_session.input.isEmpty)
          AppStatus(message: context.l10n.selectionHint),
        if (_session.history.isNotEmpty) ...[
          const SizedBox(height: AppSpacing.lg),
          Row(
            children: [
              Expanded(
                child: Text(
                  context.l10n.recent,
                  style: Theme.of(context).textTheme.titleLarge,
                ),
              ),
              IconButton(
                tooltip: context.l10n.clearHistory,
                icon: const Icon(Icons.delete_outline),
                onPressed: _session.clearHistory,
              ),
            ],
          ),
          Text(context.l10n.historyLocalOnly),
          for (final entry in _session.history.take(5))
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(
                entry.input,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
              ),
              subtitle: Text(
                '${localizedLanguages(context.l10n)[entry.result.source] ?? entry.result.source} → '
                '${localizedLanguages(context.l10n)[entry.result.target] ?? entry.result.target}',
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

/// Paste, gallery and camera as three equal, labelled targets.
class _CaptureBar extends StatelessWidget {
  const _CaptureBar({
    required this.onPaste,
    required this.onGallery,
    required this.onCamera,
  });
  final VoidCallback onPaste, onGallery, onCamera;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final colors = Theme.of(context).colorScheme;
    final largeText = MediaQuery.textScalerOf(context).scale(1) > 1.3;
    return DecoratedBox(
      decoration: BoxDecoration(
        color: colors.surface,
        border: Border(top: BorderSide(color: colors.outlineVariant)),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(
          horizontal: AppSpacing.md,
          vertical: AppSpacing.xs,
        ),
        child: Row(
          children: [
            for (final (label, icon, action) in [
              (l10n.paste, Icons.content_paste, onPaste),
              (l10n.chooseImage, Icons.image_outlined, onGallery),
              (l10n.takePhoto, Icons.camera_alt_outlined, onCamera),
            ])
              Expanded(
                child: TextButton(
                  onPressed: action,
                  style: TextButton.styleFrom(
                    foregroundColor: colors.onSurface,
                    padding: const EdgeInsets.symmetric(
                      horizontal: AppSpacing.xs,
                      vertical: AppSpacing.compact,
                    ),
                    minimumSize: const Size.fromHeight(AppSpacing.touchTarget),
                  ),
                  child: FittedBox(
                    fit: BoxFit.scaleDown,
                    child: Flex(
                      direction: largeText ? Axis.vertical : Axis.horizontal,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(icon, size: 20, color: colors.primary),
                        const SizedBox(
                          width: AppSpacing.sm,
                          height: AppSpacing.xs,
                        ),
                        Text(label, maxLines: 1),
                      ],
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
