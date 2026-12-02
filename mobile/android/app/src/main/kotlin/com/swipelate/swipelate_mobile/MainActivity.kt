package com.swipelate.swipelate_mobile

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.speech.tts.TextToSpeech
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors
import java.util.Locale

open class MainActivity : FlutterActivity() {
    private val worker = Executors.newSingleThreadExecutor()
    private var channel: MethodChannel? = null
    private var ready = false
    private var shareGeneration = 0L
    private var pending: Map<String, String>? = null
    private var canReplace = false
    private var tts: TextToSpeech? = null
    private var speechReady = false
    private var speechResult: MethodChannel.Result? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        receive(intent)
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        channel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "com.swipelate/mobile").apply {
            setMethodCallHandler { call, result ->
                when (call.method) {
                    "takeShared" -> {
                        ready = true
                        result.success(pending)
                        pending = null
                    }
                    "closeShared" -> {
                        result.success(null)
                        finish()
                    }
                    "replaceText" -> {
                        val text = call.argument<String>("text")
                        if (!canReplace || text == null) {
                            result.error("readonly", null, null)
                        } else {
                            setResult(RESULT_OK, Intent().putExtra(Intent.EXTRA_PROCESS_TEXT, text))
                            result.success(null)
                            finish()
                        }
                    }
                    "openInApp" -> {
                        val text = call.argument<String>("text") ?: ""
                        startActivity(Intent(this@MainActivity, MainActivity::class.java).apply {
                            action = "com.swipelate.OPEN_TEXT"
                            putExtra(Intent.EXTRA_TEXT, text)
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                        })
                        result.success(null)
                        finish()
                    }
                    "shareText" -> {
                        val text = call.argument<String>("text") ?: ""
                        startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(Intent.EXTRA_TEXT, text)
                        }, call.argument<String>("chooserTitle") ?: getString(R.string.share_translation)))
                        result.success(null)
                    }
                    "speakText" -> speak(call.argument<String>("text") ?: "",
                        call.argument<String>("language") ?: "vi", result)
                    else -> result.notImplemented()
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        receive(intent)
    }

    private fun receive(intent: Intent) {
        val generation = ++shareGeneration
        canReplace = intent.action == Intent.ACTION_PROCESS_TEXT &&
            !intent.getBooleanExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true)
        when (intent.action) {
            Intent.ACTION_PROCESS_TEXT -> deliverText(intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT))
            "com.swipelate.OPEN_TEXT" -> deliverText(intent.getCharSequenceExtra(Intent.EXTRA_TEXT))
            Intent.ACTION_SEND -> {
                if (intent.type?.startsWith("image/") == true) {
                    val uri = if (Build.VERSION.SDK_INT >= 33) {
                        intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                    } else {
                        @Suppress("DEPRECATION")
                        intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
                    }
                    if (uri?.scheme != "content") {
                        deliver(mapOf("error" to "invalid_image"))
                        return
                    }
                    worker.execute { receiveImage(uri, generation) }
                } else {
                    deliverText(intent.getCharSequenceExtra(Intent.EXTRA_TEXT))
                }
            }
        }
    }

    private fun deliverText(value: CharSequence?) {
        val text = value?.toString()?.trim()
        when {
            text.isNullOrEmpty() -> deliver(mapOf("error" to "no_text"))
            text.codePointCount(0, text.length) > 5000 ->
                deliver(mapOf("error" to "text_too_long"))
            else -> deliver(mapOf("text" to text))
        }
    }

    private fun receiveImage(uri: Uri, generation: Long) {
        var file: File? = null
        val payload = try {
            val destination = File.createTempFile("share-", ".img", cacheDir)
            file = destination
            val input = contentResolver.openInputStream(uri) ?: throw IOException("Image unavailable")
            input.use {
                destination.outputStream().use { output ->
                    val buffer = ByteArray(8192)
                    var total = 0
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        total += read
                        if (total > 18 * 1024 * 1024) throw IOException("Image too large")
                        output.write(buffer, 0, read)
                    }
                }
            }
            mapOf("image" to destination.absolutePath)
        } catch (_: Exception) {
            file?.delete()
            mapOf("error" to "image_too_large")
        }
        runOnUiThread {
            if (isDestroyed || generation != shareGeneration) file?.delete() else deliver(payload)
        }
    }

    private fun deliver(payload: Map<String, String>) {
        val content = payload + ("canReplace" to canReplace.toString())
        if (ready) channel?.invokeMethod("sharedContent", content)
        else {
            pending?.get("image")?.let { File(it).delete() }
            pending = content
        }
    }

    private fun speak(text: String, language: String, result: MethodChannel.Result) {
        if (speechResult != null) {
            result.error("busy", null, null)
            return
        }
        fun play() {
            val status = tts?.setLanguage(Locale.forLanguageTag(language))
            if (status == null || status < TextToSpeech.LANG_AVAILABLE) {
                result.error("language", null, null)
            } else if (tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "translation") == TextToSpeech.ERROR) {
                result.error("speech", null, null)
            } else result.success(null)
        }
        if (speechReady) { play(); return }
        speechResult = result
        tts = TextToSpeech(this) { status ->
            runOnUiThread {
                if (speechResult == null) return@runOnUiThread
                speechResult = null
                speechReady = status == TextToSpeech.SUCCESS
                if (speechReady) play()
                else {
                    tts?.shutdown()
                    tts = null
                    result.error("speech", null, null)
                }
            }
        }
    }

    override fun onDestroy() {
        speechResult?.error("closed", null, null)
        speechResult = null
        tts?.stop()
        tts?.shutdown()
        pending?.get("image")?.let { File(it).delete() }
        channel?.setMethodCallHandler(null)
        worker.shutdown()
        super.onDestroy()
    }
}
