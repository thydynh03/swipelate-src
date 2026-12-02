import 'dart:async';
import 'dart:io';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'services.dart';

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
          padding: EdgeInsets.all(26),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Dịch từ ứng dụng khác',
                style: TextStyle(fontSize: 22, fontWeight: FontWeight.w700),
              ),
              SizedBox(height: 12),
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
      padding: const EdgeInsets.fromLTRB(20, 18, 20, 26),
      children: [
        if (!quick) ...[
          Text('Dịch nhanh', style: Theme.of(context).textTheme.displaySmall),
          const SizedBox(height: 7),
          const Text('Dán văn bản hoặc chọn ảnh để dịch.'),
          const SizedBox(height: 22),
        ],
        if (quick && result != null) _result(context, result),
        if (quick && _busy)
          const Padding(
            padding: EdgeInsets.only(bottom: 12),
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
              padding: EdgeInsets.symmetric(horizontal: 8),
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
        const SizedBox(height: 10),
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
        const SizedBox(height: 12),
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
            const SizedBox(width: 8),
            Expanded(
              child: OutlinedButton.icon(
                onPressed: _pick,
                icon: const Icon(Icons.image_outlined, size: 18),
                label: const Text('Chọn ảnh'),
              ),
            ),
          ],
        ),
        const SizedBox(height: 10),
        FilledButton.icon(
          onPressed: _busy ? null : _run,
          icon: const Icon(Icons.translate, size: 18),
          label: Text(_busy ? 'Đang dịch…' : 'Dịch với Google'),
        ),
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(top: 10),
            child: Text(
              _error!,
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
          ),
        if (!quick && result != null) ...[
          const SizedBox(height: 18),
          _result(context, result),
        ],
        if (!quick && widget.preferences.getBool('share_hint') != true) ...[
          const SizedBox(height: 16),
          TextButton.icon(
            onPressed: _help,
            icon: const Icon(Icons.ios_share, size: 18),
            label: const Text('Cách dịch từ ứng dụng khác'),
          ),
        ],
      ],
    );
  }

  Widget _result(BuildContext context, Translation result) => Container(
    margin: const EdgeInsets.only(bottom: 14),
    padding: const EdgeInsets.fromLTRB(16, 14, 16, 8),
    decoration: BoxDecoration(
      color: Theme.of(context).brightness == Brightness.dark
          ? Theme.of(context).colorScheme.surfaceContainerHighest
          : const Color(0xfff8e9e1),
      borderRadius: BorderRadius.circular(12),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          result.offline ? 'Bản dịch ngoại tuyến' : 'Bản dịch',
          style: const TextStyle(fontWeight: FontWeight.w700),
        ),
        const SizedBox(height: 6),
        const TranslationAttribution(),
        SelectableText(
          result.text,
          style: const TextStyle(fontSize: 21, height: 1.35),
        ),
        Wrap(
          spacing: 6,
          children: [
            TextButton.icon(
              onPressed: () => copyResult(context, result.text),
              icon: const Icon(Icons.copy, size: 16),
              label: const Text('Sao chép'),
            ),
            TextButton.icon(
              onPressed: () => widget.onReply(
                result.source.isEmpty || result.source == 'vi'
                    ? 'en'
                    : result.source,
              ),
              icon: const Icon(Icons.edit_outlined, size: 16),
              label: const Text('Soạn phản hồi'),
            ),
          ],
        ),
      ],
    ),
  );
}

Future<void> copyResult(BuildContext context, String text) async {
  await Clipboard.setData(ClipboardData(text: text));
  if (context.mounted) {
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(const SnackBar(content: Text('Đã sao chép')));
  }
}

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
            padding: const EdgeInsets.all(16),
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

class PhotoSheet extends StatefulWidget {
  const PhotoSheet({super.key, required this.path});
  final String path;

  @override
  State<PhotoSheet> createState() => _PhotoSheetState();
}

class _PhotoSheetState extends State<PhotoSheet> {
  final _edit = TextEditingController();
  OcrScript _script = OcrScript.latin;
  Uint8List? _bytes;
  int _width = 0, _height = 0;
  List<TextRegion> _regions = [];
  int? _selected;
  bool _busy = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    try {
      final bytes = await File(widget.path).readAsBytes();
      final codec = await ui.instantiateImageCodec(
        bytes,
        targetWidth: 1800,
        allowUpscaling: false,
      );
      try {
        final frame = await codec.getNextFrame();
        try {
          final png = await frame.image.toByteData(
            format: ui.ImageByteFormat.png,
          );
          if (png == null) throw const ApiError('Không mở được ảnh.');
          if (!mounted) return;
          setState(() {
            _bytes = png.buffer.asUint8List();
            _width = frame.image.width;
            _height = frame.image.height;
          });
          await _read();
        } finally {
          frame.image.dispose();
        }
      } finally {
        codec.dispose();
      }
    } on Exception {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = 'Không mở được ảnh này.';
        });
      }
    }
  }

  Future<void> _read() async {
    setState(() {
      _busy = true;
      _error = null;
      _regions = [];
      _selected = null;
      _edit.clear();
    });
    File? file;
    try {
      file = await tempImage(_bytes!);
      final regions = await recognize(file.path, _width, _height, _script);
      if (!mounted) return;
      setState(() {
        _regions = regions;
        _edit.text = regions.map((r) => r.text).join('\n');
        if (regions.isEmpty) {
          _error = 'Chưa nhận ra chữ. Thử đổi nhóm chữ hoặc chọn ảnh rõ hơn.';
        }
      });
    } on Exception {
      if (mounted) {
        setState(
          () => _error = 'Nhận diện chữ chưa hoàn tất. Hãy thử nhóm chữ khác.',
        );
      }
    } finally {
      if (file != null) await file.parent.delete(recursive: true);
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  void dispose() {
    _edit.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
    child: SizedBox(
      height: MediaQuery.sizeOf(context).height * .8,
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  'Chữ trong ảnh',
                  style: Theme.of(context).textTheme.titleLarge,
                ),
              ),
              IconButton(
                tooltip: 'Đóng',
                onPressed: () => Navigator.pop(context),
                icon: const Icon(Icons.close),
              ),
            ],
          ),
          Wrap(
            spacing: 6,
            children: [
              for (final script in OcrScript.values)
                ChoiceChip(
                  label: Text(script.label),
                  selected: _script == script,
                  onSelected: _busy || _bytes == null
                      ? null
                      : (_) {
                          if (_script == script) return;
                          _script = script;
                          unawaited(_read());
                        },
                ),
            ],
          ),
          if (_busy) const LinearProgressIndicator(),
          if (_bytes != null)
            LayoutBuilder(
              builder: (context, constraints) {
                final scale = (constraints.maxWidth / _width).clamp(
                  0.0,
                  300 / _height,
                );
                final width = _width * scale, height = _height * scale;
                return Center(
                  child: SizedBox(
                    width: width,
                    height: height,
                    child: Stack(
                      children: [
                        Positioned.fill(
                          child: Image.memory(_bytes!, fit: BoxFit.fill),
                        ),
                        for (final (i, region) in _regions.indexed)
                          Positioned(
                            left: (region.x * width).clamp(
                              0,
                              math.max(0.0, width - 32),
                            ),
                            top: (region.y * height).clamp(
                              0,
                              math.max(0.0, height - 28),
                            ),
                            child: IconButton.filledTonal(
                              style: IconButton.styleFrom(
                                backgroundColor: _selected == i
                                    ? Theme.of(context).colorScheme.primary
                                    : Theme.of(context).colorScheme.surface,
                                foregroundColor: _selected == i
                                    ? Theme.of(context).colorScheme.onPrimary
                                    : Theme.of(context).colorScheme.onSurface,
                                minimumSize: const Size(34, 34),
                              ),
                              tooltip: 'Vùng chữ ${i + 1}',
                              onPressed: () => setState(() {
                                _selected = i;
                                _edit.text = region.text;
                              }),
                              icon: Text((i + 1).toString()),
                            ),
                          ),
                      ],
                    ),
                  ),
                );
              },
            ),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(top: 10),
              child: Text(_error!),
            ),
          const SizedBox(height: 12),
          TextField(
            controller: _edit,
            minLines: 2,
            maxLines: 6,
            onChanged: (_) => setState(() {}),
            decoration: const InputDecoration(
              labelText: 'Sửa chữ trước khi dịch',
              alignLabelWithHint: true,
            ),
          ),
          const SizedBox(height: 12),
          FilledButton(
            onPressed: _busy || _edit.text.trim().isEmpty
                ? null
                : () => Navigator.pop(context, _edit.text),
            child: const Text('Dịch chữ đã chọn'),
          ),
        ],
      ),
    ),
  );
}
