import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../l10n/localization.dart';
import '../services.dart';
import '../services/vocab_store.dart';
import '../theme/tokens.dart';
import '../widgets/app_components.dart';

class VocabScreen extends StatefulWidget {
  const VocabScreen({
    super.key,
    required this.store,
    required this.sync,
    this.embedded = false,
  });

  /// Shown as a home tab, which already has its own app bar.
  final bool embedded;

  final VocabStore store;
  final VocabSyncService sync;

  @override
  State<VocabScreen> createState() => _VocabScreenState();
}

class _VocabScreenState extends State<VocabScreen> {
  String _query = '';
  String? _syncError;
  bool _syncing = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) unawaited(_refresh());
    });
  }

  Future<void> _refresh({bool enable = false}) async {
    if (_syncing) return;
    setState(() {
      _syncing = true;
      _syncError = null;
    });
    try {
      await widget.sync.sync(enable: enable);
    } on Object catch (error) {
      if (mounted) {
        setState(
          () => _syncError = error is ApiError
              ? error.message
              : context.l10n.vocabSyncError,
        );
      }
    } finally {
      if (mounted) setState(() => _syncing = false);
    }
  }

  Future<void> _local(Future<void> Function() operation) async {
    try {
      await operation();
    } on Object catch (_) {
      if (mounted) showAppToast(context, context.l10n.vocabLocalError);
    }
  }

  Future<void> _remove(VocabCard card) async {
    final store = widget.store;
    await _local(() async {
      await store.toggle(
        card.front,
        Translation(card.back, card.from, card.to),
        context.l10n.vocabFull,
      );
      if (!mounted) return;
      final messenger = ScaffoldMessenger.of(context);
      messenger.hideCurrentSnackBar();
      messenger.showSnackBar(
        SnackBar(
          content: Text(context.l10n.vocabRemoved),
          action: SnackBarAction(
            label: context.l10n.vocabUndo,
            onPressed: () =>
                unawaited(_local(() => store.restoreRemoved(card))),
          ),
        ),
      );
    });
  }

  Future<void> _study(List<VocabCard> cards, {bool quiz = false}) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute(
        builder: (_) =>
            VocabStudy(store: widget.store, cards: cards, quiz: quiz),
      ),
    );
    if (mounted && widget.store.syncEnabled) await _refresh();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: widget.embedded
        ? null
        : AppBar(title: Text(context.l10n.vocabTitle)),
    body: SafeArea(
      child: FutureBuilder(
        future: widget.store.ready,
        builder: (context, snapshot) {
          if (snapshot.hasError) {
            return Center(child: Text(context.l10n.vocabLocalError));
          }
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          return ListenableBuilder(listenable: widget.store, builder: _content);
        },
      ),
    ),
  );

  Widget _content(BuildContext context, Widget? _) {
    final l10n = context.l10n;
    final store = widget.store;
    final now = DateTime.now();
    final all = store.cards;
    final due = store.due(now);
    final matching = all
        .where(
          (c) =>
              c.front.toLowerCase().contains(_query) ||
              c.back.toLowerCase().contains(_query),
        )
        .toList();
    final canQuiz =
        all.map((c) => store.reverse ? c.front : c.back).toSet().length >= 4;
    return RefreshIndicator(
      onRefresh: _refresh,
      child: ListView.builder(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(
          AppSpacing.xl,
          0,
          AppSpacing.xl,
          AppSpacing.xl,
        ),
        itemCount: matching.length + 1,
        itemBuilder: (context, index) {
          if (index > 0) {
            final card = matching[index - 1];
            return ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(card.front),
              subtitle: Text(card.back),
              trailing: IconButton(
                tooltip: l10n.vocabUnsave,
                onPressed: () => unawaited(_remove(card)),
                icon: const Icon(Icons.bookmark_remove_outlined),
              ),
            );
          }
          return Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Wrap(
                spacing: AppSpacing.lg,
                runSpacing: AppSpacing.sm,
                children: [
                  Text(
                    l10n.vocabDueCount(
                      due.where((c) => c.review != null).length,
                    ),
                  ),
                  Text(
                    l10n.vocabNewCount(
                      all.where((c) => c.review == null).length,
                    ),
                  ),
                  Text(l10n.vocabTotal(all.length)),
                  Text(l10n.vocabStreak(store.streak(now))),
                ],
              ),
              const SizedBox(height: AppSpacing.md),
              Wrap(
                spacing: AppSpacing.sm,
                runSpacing: AppSpacing.sm,
                children: [
                  AppAction(
                    label: l10n.vocabStudy,
                    icon: Icons.style_outlined,
                    primary: true,
                    onPressed: due.isEmpty
                        ? null
                        : () => unawaited(_study(due)),
                  ),
                  AppAction(
                    label: l10n.vocabQuiz,
                    icon: Icons.quiz_outlined,
                    onPressed: !canQuiz
                        ? null
                        : () => unawaited(_study(all, quiz: true)),
                  ),
                ],
              ),
              if (all.isNotEmpty && !canQuiz) Text(l10n.vocabQuizMinimum),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(l10n.vocabReverse),
                value: store.reverse,
                onChanged: (value) =>
                    unawaited(_local(() => store.setReverse(value))),
              ),
              if (_syncing)
                AppStatus(
                  message: l10n.vocabSyncing,
                  kind: AppStatusKind.loading,
                )
              else ...[
                if (_syncError != null)
                  AppStatus(message: _syncError!, kind: AppStatusKind.error)
                else if (store.syncEnabled && store.lastSync > 0)
                  Text(
                    l10n.vocabSynced(
                      MaterialLocalizations.of(context).formatShortDate(
                        DateTime.fromMillisecondsSinceEpoch(store.lastSync),
                      ),
                    ),
                  )
                else
                  Text(l10n.vocabLocalOnly),
                Wrap(
                  spacing: AppSpacing.sm,
                  children: [
                    TextButton.icon(
                      onPressed: () => unawaited(_refresh(enable: true)),
                      label: Text(l10n.vocabSyncNow),
                      icon: const Icon(Icons.sync),
                    ),
                    if (store.syncEnabled)
                      TextButton(
                        onPressed: () => unawaited(_local(store.stopSync)),
                        child: Text(l10n.vocabStopSync),
                      ),
                  ],
                ),
              ],
              TextField(
                decoration: InputDecoration(
                  labelText: l10n.vocabSearch,
                  prefixIcon: const Icon(Icons.search),
                ),
                onChanged: (value) =>
                    setState(() => _query = value.trim().toLowerCase()),
              ),
              if (matching.isEmpty)
                AppStatus(
                  message: all.isEmpty ? l10n.vocabEmpty : l10n.vocabNoMatch,
                ),
            ],
          );
        },
      ),
    );
  }
}

class VocabStudy extends StatefulWidget {
  const VocabStudy({
    super.key,
    required this.store,
    required this.cards,
    required this.quiz,
  });

  final VocabStore store;
  final List<VocabCard> cards;
  final bool quiz;

  @override
  State<VocabStudy> createState() => _VocabStudyState();
}

class _VocabStudyState extends State<VocabStudy> {
  late final List<VocabCard> _cards;
  late final bool _reverse;
  List<String> _choices = [];
  int _index = 0;
  int _correct = 0;
  String? _answer;
  bool _revealed = false;
  bool _busy = false;

  String _front(VocabCard card) => _reverse ? card.back : card.front;
  String _back(VocabCard card) => _reverse ? card.front : card.back;

  @override
  void initState() {
    super.initState();
    _reverse = widget.store.reverse;
    _cards = widget.quiz
        ? (widget.cards.toList()..shuffle()).take(10).toList()
        : widget.cards;
    _prepareChoices();
  }

  void _prepareChoices() {
    if (!widget.quiz || _index == _cards.length) return;
    final correct = _back(_cards[_index]);
    final distractors =
        widget.cards
            .map(_back)
            .where((answer) => answer != correct)
            .toSet()
            .toList()
          ..shuffle();
    _choices = [correct, ...distractors.take(3)]..shuffle();
  }

  void _next() {
    unawaited(HapticFeedback.selectionClick());
    setState(() {
      _index++;
      _revealed = false;
      _answer = null;
      _prepareChoices();
    });
  }

  Future<void> _record(
    Future<void> Function() save,
    VoidCallback advance,
  ) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await save();
      if (mounted) advance();
    } on Object {
      if (mounted) showAppToast(context, context.l10n.vocabLocalError);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _speak(VocabCard card) async {
    try {
      await bridge.invokeMethod<void>('speakText', {
        'text': _revealed ? _back(card) : _front(card),
        'language': _revealed == _reverse ? card.from : card.to,
      });
    } on PlatformException catch (error) {
      if (!mounted) return;
      showAppToast(
        context,
        error.code == 'language'
            ? context.l10n.speechLanguage
            : context.l10n.speechError,
      );
    } on MissingPluginException {
      if (mounted) showAppToast(context, context.l10n.speechError);
    }
  }

  Widget _button(String label, VoidCallback? action) => OutlinedButton(
    onPressed: action,
    style: OutlinedButton.styleFrom(
      minimumSize: const Size.fromHeight(AppSpacing.touchTarget),
    ),
    child: Text(label, textAlign: TextAlign.center),
  );

  /// Whole intervals read as "1", not "1.0".
  num _days(num value) => value % 1 == 0 ? value.toInt() : value;

  /// One row normally; two rows at large text sizes so labels are not shrunk.
  Widget _gradeBar(List<Widget> buttons) {
    final perRow = MediaQuery.textScalerOf(context).scale(1) > 1.3 ? 2 : 4;
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        for (var start = 0; start < buttons.length; start += perRow)
          Padding(
            padding: EdgeInsets.only(top: start == 0 ? 0 : AppSpacing.sm),
            child: Row(
              children: [
                for (final button in buttons.skip(start).take(perRow))
                  Expanded(
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 3),
                      child: button,
                    ),
                  ),
              ],
            ),
          ),
      ],
    );
  }

  Widget _gradeButton(String label, String due, VoidCallback? action) =>
      OutlinedButton(
        onPressed: action,
        style: OutlinedButton.styleFrom(
          minimumSize: const Size.fromHeight(56),
          padding: const EdgeInsets.symmetric(
            horizontal: AppSpacing.xs,
            vertical: AppSpacing.compact,
          ),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            FittedBox(fit: BoxFit.scaleDown, child: Text(label, maxLines: 1)),
            Text(
              due,
              textAlign: TextAlign.center,
              style: AppTypography.caption.copyWith(
                color: Theme.of(context).colorScheme.onSurfaceVariant,
              ),
            ),
          ],
        ),
      );

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final complete = _index == _cards.length;
    final card = complete ? null : _cards[_index];
    final labels = [
      l10n.vocabAgain,
      l10n.vocabHard,
      l10n.vocabGood,
      l10n.vocabEasy,
    ];
    final now = DateTime.now().millisecondsSinceEpoch;
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.quiz ? l10n.vocabQuiz : l10n.vocabStudy),
      ),
      // Grading happens on every card, so it stays under the thumb.
      bottomNavigationBar: card == null || widget.quiz
          ? null
          : SafeArea(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(
                  AppSpacing.md,
                  AppSpacing.sm,
                  AppSpacing.md,
                  AppSpacing.md,
                ),
                child: !_revealed
                    ? FilledButton(
                        style: FilledButton.styleFrom(
                          minimumSize: const Size.fromHeight(56),
                        ),
                        onPressed: () => setState(() => _revealed = true),
                        child: Text(l10n.vocabReveal),
                      )
                    : _gradeBar([
                        for (final (grade, label) in labels.indexed)
                          _gradeButton(
                            label,
                            grade == 0
                                ? l10n.vocabOneMinute
                                : l10n.vocabNextDays(
                                    _days(card.grade(grade, now)['ivl'] as num),
                                  ),
                            _busy
                                ? null
                                : () => unawaited(
                                    _record(
                                      () => widget.store.record(card, grade),
                                      _next,
                                    ),
                                  ),
                          ),
                      ]),
              ),
            ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(AppSpacing.xl),
          children: [
            if (card == null) ...[
              Text(
                l10n.vocabFinished,
                style: Theme.of(context).textTheme.headlineSmall,
              ),
              Text(
                widget.quiz
                    ? l10n.vocabScore(_correct, _index)
                    : l10n.vocabReviewed(_index),
              ),
              const SizedBox(height: AppSpacing.lg),
              FilledButton(
                onPressed: () => Navigator.pop(context),
                child: Text(l10n.vocabClose),
              ),
            ] else ...[
              Text(l10n.vocabProgress(_index + 1, _cards.length)),
              const SizedBox(height: AppSpacing.sm),
              ClipRRect(
                borderRadius: BorderRadius.circular(AppRadius.small),
                child: LinearProgressIndicator(
                  value: _index / _cards.length,
                  semanticsLabel: l10n.vocabProgress(_index + 1, _cards.length),
                ),
              ),
              const SizedBox(height: AppSpacing.md),
              if (widget.quiz)
                Text(
                  _front(card),
                  style: Theme.of(context).textTheme.headlineSmall,
                )
              else
                Card(
                  margin: EdgeInsets.zero,
                  child: InkWell(
                    onTap: () => setState(() => _revealed = !_revealed),
                    borderRadius: BorderRadius.circular(AppRadius.card),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(
                        horizontal: AppSpacing.xl,
                        vertical: AppSpacing.xxxl * 2,
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          AnimatedSwitcher(
                            duration: const Duration(milliseconds: 160),
                            child: Text(
                              _revealed ? _back(card) : _front(card),
                              key: ValueKey((_index, _revealed)),
                              textAlign: TextAlign.center,
                              style: Theme.of(context).textTheme.headlineSmall,
                            ),
                          ),
                          const SizedBox(height: AppSpacing.sm),
                          Text(
                            _revealed ? l10n.vocabShowFront : l10n.vocabReveal,
                            textAlign: TextAlign.center,
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton.icon(
                  onPressed: () => unawaited(_speak(card)),
                  icon: const Icon(Icons.volume_up_outlined),
                  label: Text(l10n.listen),
                ),
              ),
              if (widget.quiz)
                for (final choice in _choices)
                  _button(
                    choice,
                    _busy || _answer != null
                        ? null
                        : () => unawaited(
                            _record(
                              () => widget.store.recordQuiz(
                                choice == _back(card),
                              ),
                              () {
                                setState(() {
                                  _answer = choice;
                                  if (choice == _back(card)) _correct++;
                                });
                              },
                            ),
                          ),
                  ),
              if (_answer != null) ...[
                Semantics(
                  liveRegion: true,
                  child: Text(
                    _answer == _back(card)
                        ? l10n.vocabCorrect
                        : l10n.vocabAnswer(_back(card)),
                  ),
                ),
                FilledButton(onPressed: _next, child: Text(l10n.vocabNext)),
              ],
            ],
          ],
        ),
      ),
    );
  }
}
