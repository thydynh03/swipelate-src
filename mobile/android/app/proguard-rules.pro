# Flutter and plugins supply their consumer rules. Keep release shrinking enabled.
# The plugin references this optional script, but OcrScript never exposes it.
# Do not suppress Chinese/Japanese/Korean: those models must be packaged.
-dontwarn com.google.mlkit.vision.text.devanagari.DevanagariTextRecognizerOptions
-dontwarn com.google.mlkit.vision.text.devanagari.DevanagariTextRecognizerOptions$Builder
