"""Generate native launch/permission/extension copy from the Flutter ARB catalogs.

Run after editing ARB files: python tool/generate_native_l10n.py
The iOS extension is a separate native process and follows the system language.
"""
import json
from pathlib import Path
from xml.sax.saxutils import escape

ROOT = Path(__file__).resolve().parents[1]


def write_strings(path, values):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        '// Generated from lib/l10n/app_*.arb. Do not edit.\n'
        + ''.join(f'{json.dumps(k)} = {json.dumps(v, ensure_ascii=False)};\n'
                  for k, v in values.items()), encoding='utf-8')


for locale in ('en', 'vi'):
    data = json.loads((ROOT / f'lib/l10n/app_{locale}.arb').read_text(encoding='utf-8'))
    write_strings(ROOT / f'ios/TranslateAction/{locale}.lproj/Localizable.strings',
                  {k: v for k, v in data.items() if not k.startswith('@') and '{' not in v})
    write_strings(ROOT / f'ios/TranslateAction/{locale}.lproj/InfoPlist.strings',
                  {'CFBundleDisplayName': data['translateWithSwipelate']})
    write_strings(ROOT / f'ios/Runner/{locale}.lproj/InfoPlist.strings', {
        'NSPhotoLibraryUsageDescription': data['photoPermission'],
        'NSCameraUsageDescription': data['cameraPermission'],
    })
    values = 'values' if locale == 'en' else 'values-vi'
    path = ROOT / f'android/app/src/main/res/{values}/strings.xml'
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text('<!-- Generated from ARB. Do not edit. -->\n<resources>\n'
                    + ''.join(f'    <string name="{key}">{escape(data[arb])}</string>\n'
                              for key, arb in [('translate_with_swipelate', 'translateWithSwipelate'),
                                               ('share_translation', 'shareTranslation')])
                    + '</resources>\n', encoding='utf-8')
