import '../l10n/localization.dart';
import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../services.dart';
import '../services/vocab_store.dart' show mobileSessionKey;
import '../theme/tokens.dart';
import '../widgets/copy_result.dart';
import '../widgets/language_button.dart';
import '../widgets/translation_attribution.dart';
import '../widgets/app_components.dart';
import '../widgets/offline_notice.dart';

class WritingView extends StatefulWidget {
  const WritingView({
    super.key,
    required this.api,
    required this.languages,
    required this.requestedLanguage,
    required this.active,
    this.replyRequest = 0,
    this.preferredTarget,
    this.onApplyTarget,
  });
  final SwipelateApi api;
  final Map<String, String> languages;
  final String? requestedLanguage;
  final bool active;
  final int replyRequest;
  final String? preferredTarget;
  final Future<void> Function(String)? onApplyTarget;

  @override
  State<WritingView> createState() => _WritingViewState();
}

class _WritingViewState extends State<WritingView> {
  Map<String, String> get _tones => {
    'fix': context.l10n.toneFix,
    'polite': context.l10n.tonePolite,
    'professional': context.l10n.toneProfessional,
    'concise': context.l10n.toneConcise,
    'friendly': context.l10n.toneFriendly,
  };
  bool get _ios => defaultTargetPlatform == TargetPlatform.iOS;
  final _storage = const FlutterSecureStorage();
  final _email = TextEditingController();
  final _otp = TextEditingController();
  final _promo = TextEditingController();
  List<Json> _changes = [];
  bool _upgradeNeeded = false;
  final _draft = TextEditingController();
  final _result = TextEditingController();
  String? _token, _emailSent, _error, _meaning, _warning, _accountNotice;
  Json? _account;
  bool _busy = false, _loadingMeaning = false, _initialized = false;
  bool _hasResult = false;
  bool _vietnameseDraft = true;
  String _language = 'en', _tone = 'fix';
  String _before = '';
  int _meaningGeneration = 0;
  bool _meaningOffline = false;
  int? _remaining;
  bool? _available;
  bool _usedLanguageTool = false;

  bool get _canUseAi =>
      _available == true &&
      _account != null &&
      (_account!['plan'] == 'pro' || (_remaining ?? 0) > 0);

  String get _selectedTone => _canUseAi ? _tone : 'fix';

  @override
  void initState() {
    super.initState();
    _language = widget.requestedLanguage ?? 'en';
    if (widget.active) {
      _initialized = true;
      unawaited(_working(_initialize));
    }
  }

  Future<void> _checkAvailability() async {
    final available = await widget.api.mobilePolishAvailable();
    if (!mounted) return;
    setState(() => _available = available);
  }

  Future<void> _initialize() async {
    try {
      await _checkAvailability();
    } finally {
      if (mounted) await _restore();
    }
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
        if (mounted) unawaited(_working(_initialize));
      });
    }
  }

  Future<void> _restore() async {
    _token = await _storage.read(key: mobileSessionKey);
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
      _accountNotice = null;
    });
    try {
      await action();
    } on ApiError catch (failure) {
      if (failure.status == 401) {
        await _storage.delete(key: mobileSessionKey);
        if (mounted) {
          setState(() {
            _token = null;
            _account = null;
            _remaining = null;
          });
        }
      }
      if (mounted) {
        setState(() {
          _error = _ios && failure.status == 402
              ? context.l10n.noUsesLeft
              : failure.message;
          _upgradeNeeded = !_ios && failure.status == 402;
        });
      }
    } on Exception {
      if (mounted) {
        setState(() => _error = context.l10n.operationError);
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
    await _storage.write(key: mobileSessionKey, value: token);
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
      await _storage.delete(key: mobileSessionKey);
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

  Future<void> _syncTarget({required bool upload}) async {
    final target = widget.preferredTarget;
    if (upload && (target == null || target == 'auto')) {
      throw ApiError(context.l10n.accountTargetChoose);
    }
    final remote = await widget.api.request(
      '/v1/account/preferences',
      token: _token,
      body: upload ? {'target_language': target} : null,
    );
    if (!mounted) return;
    if (!upload) {
      final language = remote['target_language'];
      if (language is! String || !widget.languages.containsKey(language)) {
        throw ApiError(context.l10n.accountTargetEmpty);
      }
      await widget.onApplyTarget?.call(language);
    }
    if (mounted) {
      setState(
        () => _accountNotice = upload
            ? context.l10n.accountTargetSaved
            : context.l10n.accountTargetApplied,
      );
    }
  }

  void _openUpgrade() {
    if (_ios) return;
    _openPage('Swipelate Pro', 'https://swipelate.com/pricing.html');
  }

  void _openPage(String title, String url) {
    final controller = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..loadRequest(Uri.parse(url));
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => Scaffold(
          appBar: AppBar(title: Text(title)),
          body: SafeArea(child: WebViewWidget(controller: controller)),
        ),
      ),
    );
  }

  void _clearResult() {
    _changes = [];
    _result.clear();
    _hasResult = false;
    _usedLanguageTool = false;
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
      throw ApiError(context.l10n.polishTooLong);
    }
    FocusScope.of(context).unfocus();
    final language = _language;
    final tone = _selectedTone;
    final canUseAi = _canUseAi;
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
    Json? aiResult;
    if (canUseAi) {
      try {
        aiResult = await widget.api.request(
          '/v1/mobile/polish',
          token: _token,
          body: {
            'text': input,
            if (previous != null && previous.isNotEmpty) 'previous': previous,
            if (fromVietnamese) 'source': draft,
            'tone': tone,
            'lang': language,
            'ui': context.l10n.localeName,
          },
        );
      } on ApiError catch (error) {
        if (error.status == 404) {
          if (!mounted) return;
          setState(() => _available = false);
          if (tone != 'fix') return;
        } else if (error.status != 402 || tone != 'fix') {
          rethrow;
        }
      }
    }
    if (!mounted || _language != language || _draft.text.trim() != draft) {
      return;
    }
    if (aiResult == null && language == 'vi') {
      throw ApiError(context.l10n.grammarLanguageUnavailable);
    }
    final response = aiResult ?? await widget.api.checkGrammar(input, language);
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
        _usedLanguageTool = aiResult == null;
      }
    });
    if (_hasResult) await _backTranslate();
  }

  Future<void> _backTranslate() async {
    final text = _result.text.trim();
    if (_language == 'vi' || text.isEmpty || _loadingMeaning) return;
    if (text.runes.length > maxTranslationChars) {
      setState(() => _error = context.l10n.comparisonTooLong);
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
      Text(
        context.l10n.polish,
        style: Theme.of(context).textTheme.displaySmall,
      ),
      const SizedBox(height: AppSpacing.sm),
      Text(context.l10n.polishDescription),
      const SizedBox(height: AppSpacing.xxl),
      if (_available != true)
        AppStatus(
          message: _available == false
              ? context.l10n.polishDisabled
              : _busy
              ? context.l10n.checkingPolish
              : context.l10n.polishNotChecked,
          kind: _busy ? AppStatusKind.loading : AppStatusKind.empty,
          onRetry: _busy ? null : () => _working(_checkAvailability),
        ),
      if (_account != null)
        ..._accountControls()
      else if (_token != null)
        FilledButton(
          onPressed: _busy ? null : () => _working(_loadAccount),
          child: Text(context.l10n.loadAccount),
        )
      else
        ExpansionTile(title: Text(context.l10n.signIn), children: _signIn()),
      ..._editor(context),
      if (_busy)
        const Padding(
          padding: EdgeInsets.only(top: AppSpacing.fieldInset),
          child: LinearProgressIndicator(),
        ),
      if (_upgradeNeeded)
        TextButton(
          onPressed: _openUpgrade,
          child: Text(context.l10n.trialUsedUp),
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
    Text(context.l10n.signInDescription),
    const SizedBox(height: AppSpacing.md),
    TextField(
      controller: _email,
      enabled: !_busy && _emailSent == null,
      keyboardType: TextInputType.emailAddress,
      autofillHints: const [AutofillHints.email],
      decoration: InputDecoration(labelText: context.l10n.email),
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
        decoration: InputDecoration(labelText: context.l10n.sixDigitCode),
      ),
    ],
    const SizedBox(height: AppSpacing.md),
    FilledButton(
      onPressed: _busy
          ? null
          : () => _working(_emailSent == null ? _sendCode : _verify),
      child: Text(
        _emailSent == null ? context.l10n.sendSignInCode : context.l10n.signIn,
      ),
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
            child: Text(context.l10n.changeEmail),
          ),
          TextButton(
            onPressed: _busy ? null : () => _working(_sendCode),
            child: Text(context.l10n.resendCode),
          ),
        ],
      ),
  ];

  List<Widget> _accountControls() => [
    Wrap(
      spacing: AppSpacing.sm,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        Text(_account!['plan'] == 'pro' ? 'Swipelate Pro' : 'Swipelate'),
        if (_remaining != null) Text(context.l10n.remainingUses(_remaining!)),
        TextButton(
          onPressed: _busy ? null : () => _working(_loadAccount),
          child: Text(context.l10n.refreshAccount),
        ),
        TextButton(
          onPressed: _busy ? null : () => _working(_logout),
          child: Text(context.l10n.signOut),
        ),
      ],
    ),
    for (final field in ['pro_until', 'grace_until'])
      if (DateTime.tryParse(_account![field] as String? ?? '') case final date?)
        Text(
          '${field == 'pro_until' ? context.l10n.proUntil : context.l10n.graceUntil}: '
          '${date.toLocal().day}/${date.toLocal().month}/${date.toLocal().year}',
        ),
    if (widget.onApplyTarget != null) ...[
      Wrap(
        spacing: AppSpacing.sm,
        children: [
          TextButton(
            onPressed: _busy
                ? null
                : () => _working(() => _syncTarget(upload: true)),
            child: Text(context.l10n.accountTargetUpload),
          ),
          TextButton(
            onPressed: _busy
                ? null
                : () => _working(() => _syncTarget(upload: false)),
            child: Text(context.l10n.accountTargetDownload),
          ),
        ],
      ),
      if (_accountNotice != null) Text(_accountNotice!),
    ],
    if (!_ios) ...[
      TextButton(onPressed: _openUpgrade, child: Text(context.l10n.upgradePro)),
      TextField(
        controller: _promo,
        enabled: !_busy,
        maxLength: 40,
        decoration: InputDecoration(labelText: context.l10n.promoCode),
      ),
      TextButton(
        onPressed: _busy ? null : () => _working(_redeem),
        child: Text(context.l10n.applyCode),
      ),
    ],
  ];

  List<Widget> _editor(BuildContext context) => [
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
            label: Text(context.l10n.vietnameseDraft),
            selected: _vietnameseDraft,
            onSelected: _busy
                ? null
                : (_) => setState(() {
                    _vietnameseDraft = true;
                    _clearResult();
                  }),
          ),
          ChoiceChip(
            label: Text(context.l10n.foreignSentence),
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
      decoration: InputDecoration(
        labelText: context.l10n.draft,
        hintText: context.l10n.draftHint,
        alignLabelWithHint: true,
      ),
    ),
    const SizedBox(height: AppSpacing.xs),
    Text(context.l10n.tone, style: AppTypography.emphasis),
    Wrap(
      spacing: AppSpacing.compact,
      children: [
        for (final tone in _tones.entries)
          ChoiceChip(
            label: Text(tone.value),
            selected: _selectedTone == tone.key,
            onSelected: _busy || (!_canUseAi && tone.key != 'fix')
                ? null
                : (_) => setState(() {
                    _tone = tone.key;
                    _clearResult();
                  }),
          ),
      ],
    ),
    if (_selectedTone == 'fix')
      Wrap(
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          Text(context.l10n.grammarProvider),
          TextButton(
            onPressed: () =>
                _openPage('LanguageTool', 'https://languagetool.org/'),
            child: const Text('LanguageTool'),
          ),
        ],
      ),
    const SizedBox(height: AppSpacing.controlGap),
    FilledButton(
      onPressed: _busy || _draft.text.trim().isEmpty
          ? null
          : () => _working(_polish),
      child: Text(context.l10n.polishSentence),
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
            Text(context.l10n.beforePolish, style: AppTypography.emphasis),
            const SizedBox(height: AppSpacing.sm),
            SelectableText(_before),
          ],
        ),
      ),
      const SizedBox(height: AppSpacing.md),
      Text(context.l10n.afterPolish, style: AppTypography.emphasis),
      const SizedBox(height: AppSpacing.sm),
      TextField(
        controller: _result,
        minLines: 2,
        maxLines: 8,
        onChanged: (_) => setState(() {
          _invalidateMeaning();
          _changes = [];
        }),
        decoration: InputDecoration(
          labelText: context.l10n.reply,
          alignLabelWithHint: true,
        ),
      ),
      if (_selectedTone == 'fix')
        for (final change in _changes)
          Padding(
            padding: const EdgeInsets.only(top: AppSpacing.sm),
            child: Text(
              '${change['from']} → ${change['to']}: ${change['why']}',
            ),
          ),
      if (!_usedLanguageTool)
        TextButton(
          onPressed: _busy || !_canUseAi || _result.text.trim().isEmpty
              ? null
              : () => _working(() => _polish(alternative: true)),
          child: Text(context.l10n.alternativeWording),
        ),
      if (_warning?.isNotEmpty == true)
        Padding(
          padding: const EdgeInsets.only(top: AppSpacing.controlGap),
          child: Text(_warning!),
        ),
      if (_meaning != null) ...[
        const SizedBox(height: AppSpacing.md),
        Text(context.l10n.vietnameseMeaning, style: AppTypography.emphasis),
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
                _loadingMeaning
                    ? context.l10n.comparing
                    : context.l10n.compareVietnamese,
              ),
            ),
          AppAction(
            label: context.l10n.applyToDraft,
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
                    showAppToast(context, context.l10n.appliedToDraft);
                  },
          ),
          TextButton.icon(
            onPressed: _result.text.trim().isEmpty
                ? null
                : () => copyResult(context, _result.text),
            icon: const Icon(Icons.copy, size: 16),
            label: Text(context.l10n.copy),
          ),
        ],
      ),
    ],
  ];
}
