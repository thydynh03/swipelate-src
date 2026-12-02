import 'dart:async';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../services.dart';
import '../theme/tokens.dart';
import 'app_components.dart';
import 'photo_region_selector.dart';
import 'translation_result.dart';

typedef PhotoRecognizer =
    Future<List<TextRegion>> Function(String, int, int, OcrScript);

class PhotoSheet extends StatefulWidget {
  const PhotoSheet({
    super.key,
    required this.path,
    required this.api,
    this.source = 'auto',
    this.target = 'auto',
    this.recognizer = recognize,
  });
  final String path, source, target;
  final SwipelateApi api;
  final PhotoRecognizer recognizer;

  @override
  State<PhotoSheet> createState() => _PhotoSheetState();
}

class _PhotoSheetState extends State<PhotoSheet> {
  final _edit = TextEditingController();
  OcrScript _script = OcrScript.latin;
  ui.Image? _image;
  Uint8List? _bytes;
  List<TextRegion> _regions = [];
  Rect _selection = const Rect.fromLTWH(0, 0, 1, 1);
  bool _busy = true, _needsRead = false;
  Translation? _result;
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
        if (!mounted) {
          frame.image.dispose();
          return;
        }
        _image = frame.image;
        final png = await _image!.toByteData(format: ui.ImageByteFormat.png);
        if (!mounted) return;
        if (png == null) throw const ApiError('Không mở được ảnh.');
        setState(() => _bytes = png.buffer.asUint8List());
        await _read();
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
      _result = null;
      _edit.clear();
    });
    File? file;
    try {
      final image = _image!;
      final crop = Rect.fromLTRB(
        (_selection.left * image.width).floorToDouble(),
        (_selection.top * image.height).floorToDouble(),
        (_selection.right * image.width).ceilToDouble(),
        (_selection.bottom * image.height).ceilToDouble(),
      );
      final recorder = ui.PictureRecorder();
      Canvas(
        recorder,
      ).drawImageRect(image, crop, Offset.zero & crop.size, Paint());
      final picture = recorder.endRecording();
      final cropped = await picture.toImage(
        crop.width.toInt(),
        crop.height.toInt(),
      );
      picture.dispose();
      Uint8List bytes;
      try {
        bytes = (await cropped.toByteData(
          format: ui.ImageByteFormat.png,
        ))!.buffer.asUint8List();
      } finally {
        cropped.dispose();
      }
      file = await tempImage(bytes);
      final regions = await widget.recognizer(
        file.path,
        crop.width.toInt(),
        crop.height.toInt(),
        _script,
      );
      if (!mounted) return;
      setState(() {
        _regions = regions
            .map(
              (r) => TextRegion(
                r.text,
                (crop.left + r.x * crop.width) / image.width,
                (crop.top + r.y * crop.height) / image.height,
                r.w * crop.width / image.width,
                r.h * crop.height / image.height,
              ),
            )
            .toList();
        _edit.text = regions.map((r) => r.text).join('\n');
        _needsRead = false;
        if (regions.isEmpty) {
          _error = 'Chưa nhận ra chữ. Thử chọn lại vùng hoặc đổi nhóm chữ.';
        }
      });
    } on Exception {
      if (mounted) {
        setState(
          () =>
              _error = 'Nhận diện chưa hoàn tất. Hãy chọn lại vùng và thử lại.',
        );
      }
    } finally {
      if (file != null) await file.parent.delete(recursive: true);
      if (mounted) setState(() => _busy = false);
    }
  }

  void _select(Rect rect) => setState(() {
    _selection = rect;
    _needsRead = true;
    _result = null;
    _error = null;
    _edit.clear();
  });

  Future<void> _translate() async {
    FocusScope.of(context).unfocus();
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      if (_edit.text.runes.length > maxTranslationChars) {
        throw const ApiError(
          'Vùng này vượt 5.000 ký tự. Hãy chọn vùng nhỏ hơn.',
        );
      }
      final results = await widget.api.translate(
        [_edit.text.trim()],
        source: widget.source,
        target: widget.target,
      );
      if (mounted) setState(() => _result = results.single);
    } on Exception catch (e) {
      if (mounted) {
        setState(
          () => _error = e is ApiError
              ? e.message
              : 'Chưa dịch được. Hãy thử lại.',
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  void dispose() {
    _image?.dispose();
    _edit.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
    child: SizedBox(
      height: MediaQuery.sizeOf(context).height * .85,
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
          const Text(
            'Kéo khung trên ảnh để chọn vùng chữ, hoặc chọn vùng đã nhận diện.',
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
          if (_busy)
            const AppStatus(
              message: 'Đang xử lý ảnh…',
              kind: AppStatusKind.loading,
            ),
          if (_bytes != null)
            Center(
              child: ConstrainedBox(
                constraints: BoxConstraints(
                  maxWidth: 300 * _image!.width / _image!.height,
                ),
                child: PhotoRegionSelector(
                  bytes: _bytes!,
                  aspectRatio: _image!.width / _image!.height,
                  selection: _selection,
                  onChanged: _busy ? null : _select,
                ),
              ),
            ),
          Wrap(
            spacing: AppSpacing.sm,
            children: [
              AppAction(
                label: 'Chọn lại vùng',
                icon: Icons.crop_free,
                onPressed: _busy || _bytes == null
                    ? null
                    : () => _select(const Rect.fromLTWH(0, 0, 1, 1)),
              ),
              AppAction(
                label: 'Đọc vùng đã chọn',
                icon: Icons.document_scanner_outlined,
                onPressed: _busy || _bytes == null ? null : _read,
              ),
              for (final (i, region) in _regions.indexed)
                OutlinedButton(
                  onPressed: _busy
                      ? null
                      : () => setState(() {
                          _selection = Rect.fromLTWH(
                            region.x,
                            region.y,
                            region.w,
                            region.h,
                          ).intersect(const Rect.fromLTWH(0, 0, 1, 1));
                          _needsRead = false;
                          _result = null;
                          _error = null;
                          _edit.text = region.text;
                        }),
                  child: Text('Vùng chữ ${i + 1}'),
                ),
            ],
          ),
          if (_error != null)
            AppStatus(message: _error!, kind: AppStatusKind.error),
          const SizedBox(height: AppSpacing.md),
          AppTextInput(
            controller: _edit,
            label: 'Sửa chữ trước khi dịch',
            minLines: 2,
            onChanged: (_) => setState(() => _result = null),
          ),
          const SizedBox(height: AppSpacing.md),
          AppAction(
            label: 'Dịch chữ đã chọn',
            icon: Icons.translate,
            primary: true,
            onPressed: _busy || _needsRead || _edit.text.trim().isEmpty
                ? null
                : _translate,
          ),
          if (_result != null) ...[
            const SizedBox(height: AppSpacing.md),
            TranslationResult(result: _result!),
            TextButton(
              onPressed: () => Navigator.pop(context, _edit.text),
              child: const Text('Dùng văn bản trong tab Dịch'),
            ),
          ],
        ],
      ),
    ),
  );
}
