import '../l10n/localization.dart';
import 'package:flutter/material.dart';

import '../theme/tokens.dart';
import '../services.dart';

class LanguageButton extends StatelessWidget {
  const LanguageButton({
    super.key,
    required this.value,
    required this.options,
    required this.onChanged,
    this.recent = const [],
    this.label,
  });
  final String value;
  final Map<String, String> options;
  final ValueChanged<String> onChanged;
  final List<String> recent;
  final String? label;

  @override
  Widget build(BuildContext context) {
    final options = {
      for (final entry in this.options.entries)
        entry.key: localizedLanguages(context.l10n)[entry.key] ?? entry.value,
    };
    return OutlinedButton(
      onPressed: () async {
        final selected = await showModalBottomSheet<String>(
          context: context,
          isScrollControlled: true,
          useSafeArea: true,
          builder: (_) =>
              _LanguageList(options: options, value: value, recent: recent),
        );
        if (selected != null) onChanged(selected);
      },
      child: Semantics(
        label: '${label ?? context.l10n.language}: ${options[value] ?? value}',
        excludeSemantics: true,
        child: Row(
          children: [
            Expanded(child: Text(options[value] ?? value)),
            const Icon(Icons.keyboard_arrow_down, size: 17),
          ],
        ),
      ),
    );
  }
}

class _LanguageList extends StatefulWidget {
  const _LanguageList({
    required this.options,
    required this.value,
    required this.recent,
  });
  final Map<String, String> options;
  final String value;
  final List<String> recent;

  @override
  State<_LanguageList> createState() => _LanguageListState();
}

class _LanguageListState extends State<_LanguageList> {
  String _search = '';

  @override
  Widget build(BuildContext context) {
    final ordered = <String, String>{
      for (final code in widget.recent)
        if (widget.options.containsKey(code)) code: widget.options[code]!,
      ...widget.options,
    };
    final options = ordered.entries
        .where(
          (item) =>
              item.value.toLowerCase().contains(_search) ||
              item.key.toLowerCase().contains(_search),
        )
        .toList();
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: SizedBox(
        height: MediaQuery.sizeOf(context).height * .75,
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.all(AppSpacing.lg),
              child: TextField(
                decoration: InputDecoration(
                  labelText: context.l10n.searchLanguages,
                  prefixIcon: Icon(Icons.search),
                ),
                onChanged: (value) =>
                    setState(() => _search = value.toLowerCase().trim()),
              ),
            ),
            if (options.isEmpty)
              Padding(
                padding: EdgeInsets.all(AppSpacing.lg),
                child: Text(context.l10n.noLanguages),
              ),
            Expanded(
              child: ListView.builder(
                itemCount: options.length,
                itemBuilder: (_, i) {
                  final item = options[i];
                  return ListTile(
                    title: Text(item.value),
                    minTileHeight: AppSpacing.touchTarget,
                    selected: item.key == widget.value,
                    subtitle: widget.recent.contains(item.key)
                        ? Text(context.l10n.recentlyUsed)
                        : null,
                    trailing: item.key == widget.value
                        ? const Icon(Icons.check)
                        : null,
                    onTap: () => Navigator.pop(context, item.key),
                  );
                },
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class LanguageBar extends StatelessWidget {
  const LanguageBar({
    super.key,
    required this.source,
    required this.target,
    required this.options,
    required this.onSource,
    required this.onTarget,
    required this.onSwap,
    this.recent = const [],
  });
  final String source, target;
  final Map<String, String> options;
  final List<String> recent;
  final ValueChanged<String> onSource, onTarget;
  final VoidCallback? onSwap;

  @override
  Widget build(BuildContext context) {
    final from = LanguageButton(
      value: source,
      options: {'auto': context.l10n.autoDetect, ...options},
      label: context.l10n.sourceLanguage,
      recent: recent,
      onChanged: onSource,
    );
    final to = LanguageButton(
      value: target,
      options: {'auto': context.l10n.vietnameseEnglish, ...options},
      label: context.l10n.targetLanguage,
      recent: recent,
      onChanged: onTarget,
    );
    final swap = IconButton(
      tooltip: onSwap == null
          ? context.l10n.swapNeedsDetection
          : context.l10n.swapLanguages,
      onPressed: onSwap,
      icon: const Icon(Icons.swap_horiz),
    );
    return LayoutBuilder(
      builder: (context, constraints) {
        if (MediaQuery.textScalerOf(context).scale(14) > 22 ||
            constraints.maxWidth < 300) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              from,
              Align(alignment: Alignment.center, child: swap),
              to,
            ],
          );
        }
        return Row(
          children: [
            Expanded(child: from),
            swap,
            Expanded(child: to),
          ],
        );
      },
    );
  }
}
