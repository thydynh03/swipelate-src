import 'package:flutter/material.dart';

import '../theme/tokens.dart';

class LanguageButton extends StatelessWidget {
  const LanguageButton({
    super.key,
    required this.value,
    required this.options,
    required this.onChanged,
  });
  final String value;
  final Map<String, String> options;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) => OutlinedButton(
    onPressed: () async {
      final selected = await showModalBottomSheet<String>(
        context: context,
        isScrollControlled: true,
        useSafeArea: true,
        builder: (_) => _LanguageList(options: options, value: value),
      );
      if (selected != null) onChanged(selected);
    },
    child: Row(
      children: [
        Expanded(
          child: Text(options[value] ?? value, overflow: TextOverflow.ellipsis),
        ),
        const Icon(Icons.keyboard_arrow_down, size: 17),
      ],
    ),
  );
}

class _LanguageList extends StatefulWidget {
  const _LanguageList({required this.options, required this.value});
  final Map<String, String> options;
  final String value;

  @override
  State<_LanguageList> createState() => _LanguageListState();
}

class _LanguageListState extends State<_LanguageList> {
  String _search = '';

  @override
  Widget build(BuildContext context) {
    final options = widget.options.entries
        .where(
          (item) =>
              item.value.toLowerCase().contains(_search) ||
              item.key.toLowerCase().contains(_search),
        )
        .toList();
    return SizedBox(
      height: MediaQuery.sizeOf(context).height * .68,
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.all(AppSpacing.lg),
            child: TextField(
              decoration: const InputDecoration(
                hintText: 'Tìm ngôn ngữ',
                prefixIcon: Icon(Icons.search),
              ),
              onChanged: (value) =>
                  setState(() => _search = value.toLowerCase().trim()),
            ),
          ),
          Expanded(
            child: ListView.builder(
              itemCount: options.length,
              itemBuilder: (_, i) {
                final item = options[i];
                return ListTile(
                  title: Text(item.value),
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
    );
  }
}
