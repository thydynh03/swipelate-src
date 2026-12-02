import 'dart:async';
import 'dart:io';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../services.dart';
import '../theme/tokens.dart';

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
        padding: const EdgeInsets.all(AppSpacing.xl),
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
            spacing: AppSpacing.compact,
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
                              math.max(0.0, width - AppSpacing.touchTarget),
                            ),
                            top: (region.y * height).clamp(
                              0,
                              math.max(0.0, height - AppSpacing.touchTarget),
                            ),
                            child: IconButton.filledTonal(
                              style: IconButton.styleFrom(
                                backgroundColor: _selected == i
                                    ? Theme.of(context).colorScheme.primary
                                    : Theme.of(context).colorScheme.surface,
                                foregroundColor: _selected == i
                                    ? Theme.of(context).colorScheme.onPrimary
                                    : Theme.of(context).colorScheme.onSurface,
                                minimumSize: const Size(
                                  AppSpacing.touchTarget,
                                  AppSpacing.touchTarget,
                                ),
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
              padding: const EdgeInsets.only(top: AppSpacing.controlGap),
              child: Text(_error!),
            ),
          const SizedBox(height: AppSpacing.md),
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
          const SizedBox(height: AppSpacing.md),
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
