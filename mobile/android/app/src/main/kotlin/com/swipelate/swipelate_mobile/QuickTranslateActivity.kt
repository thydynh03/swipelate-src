package com.swipelate.swipelate_mobile

import io.flutter.embedding.android.FlutterActivityLaunchConfigs.BackgroundMode

/** A separate, standard-mode activity preserves the PROCESS_TEXT result caller. */
class QuickTranslateActivity : MainActivity() {
    override fun getInitialRoute(): String = "/quick"
    override fun getBackgroundMode(): BackgroundMode = BackgroundMode.transparent
}
