import '../l10n/localization.dart';
import 'dart:async';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../services.dart';
import '../services/translation_session.dart';
import '../theme/tokens.dart';
import '../widgets/app_components.dart';
import '../widgets/language_button.dart';
import '../widgets/photo_sheet.dart';
import '../widgets/translation_result.dart';

/// Rendered by QuickTranslateActivity over the calling app, without HomeScreen.
class QuickTranslateScreen extends StatefulWidget {
  const QuickTranslateScreen({
    super.key,
    required this.api,
    required this.preferences,
  });
  final SwipelateApi api;
  final SharedPreferences preferences;
  @override
  State<QuickTranslateScreen> createState() => _QuickTranslateScreenState();
}

class _QuickTranslateScreenState extends State<QuickTranslateScreen> {
  late final _session = TranslationSession(widget.api, widget.preferences);
  bool _canReplace = false, _receiving = true;
  String? _receiveError;
  int _shareGeneration = 0;

  @override
  void initState() {
    super.initState();
    _session.addListener(_update);
    bridge.setMethodCallHandler((call) async {
      if (call.method == 'sharedContent') await _receive(call.arguments);
    });
    unawaited(_initial());
  }

  void _update() {
    if (mounted) setState(() {});
  }

  Future<void> _initial() async {
    try {
      await _receive(await bridge.invokeMethod<Object?>('takeShared'));
    } on Exception {
      if (mounted) {
        setState(() {
          _receiving = false;
          _receiveError = context.l10n.noSharedText;
        });
      }
    }
  }

  Future<void> _receive(Object? value) async {
    if (!mounted || value is! Map) return;
    final generation = ++_shareGeneration;
    _session.edit('');
    setState(() {
      _receiving = false;
      _canReplace = value['canReplace'] == 'true';
      _receiveError = sharedError(widget.api.messages, value['error']);
    });
    if (value['text'] case final String text) {
      _session.edit(text);
      await _session.translate();
    } else if (value['image'] case final String path) {
      // Preserve image share/OCR support without mounting the full app.
      try {
        final text = await showModalBottomSheet<String>(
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
        if (!mounted || generation != _shareGeneration) return;
        if (text != null) {
          _session.edit(text);
          await _session.translate();
        } else {
          setState(() => _receiveError = context.l10n.noSelectedImageText);
        }
      } finally {
        await File(path).delete().catchError((Object _) => File(path));
      }
    }
  }

  Future<void> _native(String method, [Object? arguments]) async {
    try {
      await bridge.invokeMethod<void>(method, arguments);
    } on Exception {
      if (mounted) {
        showAppToast(context, context.l10n.operationError);
      }
    }
  }

  @override
  void dispose() {
    bridge.setMethodCallHandler(null);
    _session.removeListener(_update);
    _session.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final result = _session.result;
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) unawaited(_native('closeShared'));
      },
      child: Scaffold(
        backgroundColor: Colors.transparent,
        body: Stack(
          children: [
            Positioned.fill(
              child: Semantics(
                label: context.l10n.closeReturnSemantics,
                button: true,
                child: GestureDetector(
                  onTap: () => _native('closeShared'),
                  child: ColoredBox(color: Colors.black.withValues(alpha: .35)),
                ),
              ),
            ),
            SafeArea(
              child: Align(
                alignment: Alignment.bottomCenter,
                child: ConstrainedBox(
                  constraints: BoxConstraints(
                    maxWidth: 640,
                    maxHeight: MediaQuery.sizeOf(context).height * .76,
                  ),
                  child: Material(
                    color: Theme.of(context).colorScheme.surface,
                    borderRadius: const BorderRadius.vertical(
                      top: Radius.circular(AppRadius.sheet),
                    ),
                    clipBehavior: Clip.antiAlias,
                    child: SingleChildScrollView(
                      padding: const EdgeInsets.all(AppSpacing.xl),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Row(
                            children: [
                              Expanded(
                                child: Text(
                                  context.l10n.translateWithSwipelate,
                                  style: Theme.of(context).textTheme.titleLarge,
                                ),
                              ),
                              IconButton(
                                tooltip: context.l10n.closeReturn,
                                onPressed: () => _native('closeShared'),
                                icon: const Icon(Icons.close),
                              ),
                            ],
                          ),
                          if (_session.input.isNotEmpty) ...[
                            Text(
                              _session.input,
                              maxLines: 3,
                              overflow: TextOverflow.ellipsis,
                            ),
                            const SizedBox(height: AppSpacing.md),
                            LanguageBar(
                              source: _session.source,
                              target: _session.target,
                              options: fallbackLanguages,
                              recent: _session.recentLanguages,
                              onSource: (v) => _session.language(from: v),
                              onTarget: (v) => _session.language(to: v),
                              onSwap: _session.canSwap ? _session.swap : null,
                            ),
                            const SizedBox(height: AppSpacing.md),
                          ],
                          if (_receiving || _session.busy)
                            AppStatus(
                              message: context.l10n.translating,
                              kind: AppStatusKind.loading,
                            ),
                          if (_receiveError != null)
                            AppStatus(
                              message: _receiveError!,
                              kind: AppStatusKind.error,
                            ),
                          if (_session.error != null)
                            AppStatus(
                              message: _session.error!,
                              kind: AppStatusKind.error,
                              onRetry: _session.translate,
                            ),
                          if (result != null)
                            TranslationResult(
                              result: result,
                              compact: true,
                              onReplace: _canReplace
                                  ? () => _native('replaceText', {
                                      'text': result.text,
                                    })
                                  : null,
                            ),
                          AppAction(
                            label: context.l10n.openInApp,
                            icon: Icons.open_in_new,
                            onPressed: () =>
                                _native('openInApp', {'text': _session.input}),
                          ),
                        ],
                      ),
                    ),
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
