import '../l10n/localization.dart';
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:flutter/material.dart';

import '../theme/tokens.dart';

/// Selection coordinates are normalized to the displayed image, not the screen.
class PhotoRegionSelector extends StatefulWidget {
  const PhotoRegionSelector({
    super.key,
    required this.bytes,
    required this.aspectRatio,
    required this.selection,
    required this.onChanged,
  });
  final Uint8List bytes;
  final double aspectRatio;
  final Rect selection;
  final ValueChanged<Rect>? onChanged;

  @override
  State<PhotoRegionSelector> createState() => _PhotoRegionSelectorState();
}

class _PhotoRegionSelectorState extends State<PhotoRegionSelector> {
  Offset? _start;

  @override
  Widget build(BuildContext context) => AspectRatio(
    aspectRatio: widget.aspectRatio,
    child: LayoutBuilder(
      builder: (context, constraints) {
        final size = constraints.biggest;
        Offset normalize(Offset point) => Offset(
          (point.dx / size.width).clamp(0, 1),
          (point.dy / size.height).clamp(0, 1),
        );
        return Semantics(
          label: context.l10n.cropSemantics,
          child: GestureDetector(
            key: const ValueKey('photo-crop'),
            onPanStart: widget.onChanged == null
                ? null
                : (event) {
                    _start = normalize(event.localPosition);
                  },
            onPanUpdate: widget.onChanged == null
                ? null
                : (event) {
                    final rect = Rect.fromPoints(
                      _start!,
                      normalize(event.localPosition),
                    );
                    if (rect.width > .02 && rect.height > .02) {
                      widget.onChanged!(rect);
                    }
                  },
            child: Stack(
              children: [
                Positioned.fill(
                  child: Image.memory(
                    widget.bytes,
                    fit: BoxFit.fill,
                    // A phone photo decoded at full size takes tens of MB; the
                    // preview only needs the pixels it shows.
                    cacheWidth: math.max(
                      1,
                      (size.width * MediaQuery.devicePixelRatioOf(context))
                          .ceil(),
                    ),
                  ),
                ),
                Positioned.fromRect(
                  rect: Rect.fromLTWH(
                    widget.selection.left * size.width,
                    widget.selection.top * size.height,
                    widget.selection.width * size.width,
                    widget.selection.height * size.height,
                  ),
                  child: IgnorePointer(
                    child: DecoratedBox(
                      decoration: BoxDecoration(
                        border: Border.all(
                          color: Theme.of(context).colorScheme.primary,
                          width: 3,
                        ),
                        color: Theme.of(
                          context,
                        ).colorScheme.primary.withValues(alpha: .12),
                        borderRadius: BorderRadius.circular(AppRadius.small),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        );
      },
    ),
  );
}
