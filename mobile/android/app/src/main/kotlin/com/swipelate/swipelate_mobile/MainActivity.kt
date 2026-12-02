package com.swipelate.swipelate_mobile

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors

class MainActivity : FlutterActivity() {
    private val worker = Executors.newSingleThreadExecutor()
    private var channel: MethodChannel? = null
    private var ready = false
    private var shareGeneration = 0L
    private var pending: Map<String, String>? = null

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
                    else -> result.notImplemented()
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        receive(intent)
    }

    private fun receive(intent: Intent) {
        val generation = ++shareGeneration
        when (intent.action) {
            Intent.ACTION_PROCESS_TEXT -> deliverText(intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT))
            Intent.ACTION_SEND -> {
                if (intent.type?.startsWith("image/") == true) {
                    val uri = if (Build.VERSION.SDK_INT >= 33) {
                        intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                    } else {
                        @Suppress("DEPRECATION")
                        intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
                    }
                    if (uri?.scheme != "content") {
                        deliver(mapOf("error" to "Ứng dụng nguồn chưa gửi ảnh hợp lệ."))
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
            text.isNullOrEmpty() -> deliver(mapOf("error" to "Chưa nhận được văn bản."))
            text.codePointCount(0, text.length) > 5000 ->
                deliver(mapOf("error" to "Hãy chia sẻ đoạn văn bản tối đa 5.000 ký tự."))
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
            mapOf("error" to "Không mở được ảnh. Hãy thử ảnh nhỏ hơn 18 MB.")
        }
        runOnUiThread {
            if (isDestroyed || generation != shareGeneration) file?.delete() else deliver(payload)
        }
    }

    private fun deliver(payload: Map<String, String>) {
        if (ready) channel?.invokeMethod("sharedContent", payload)
        else {
            pending?.get("image")?.let { File(it).delete() }
            pending = payload
        }
    }

    override fun onDestroy() {
        pending?.get("image")?.let { File(it).delete() }
        channel?.setMethodCallHandler(null)
        worker.shutdown()
        super.onDestroy()
    }
}
