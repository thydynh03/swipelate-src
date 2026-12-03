import AVFoundation
import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate {
  private let speech = AVSpeechSynthesizer()
  private var mobileChannel: FlutterMethodChannel?

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    GeneratedPluginRegistrant.register(with: self)
    if let controller = window?.rootViewController as? FlutterViewController {
      let channel = FlutterMethodChannel(
        name: "com.swipelate/mobile",
        binaryMessenger: controller.binaryMessenger
      )
      mobileChannel = channel
      channel.setMethodCallHandler { [weak self] call, result in
        guard call.method == "speakText" else {
          result(FlutterMethodNotImplemented)
          return
        }
        guard let self, let arguments = call.arguments as? [String: Any],
              let text = arguments["text"] as? String, !text.isEmpty else {
          result(FlutterError(code: "speech", message: nil, details: nil))
          return
        }
        let utterance = AVSpeechUtterance(string: text)
        if let language = arguments["language"] as? String, !language.isEmpty {
          let family = language.split(separator: "-").first?.lowercased()
          guard let voice = AVSpeechSynthesisVoice(language: language) ??
              AVSpeechSynthesisVoice.speechVoices().first(where: {
                $0.language.split(separator: "-").first?.lowercased() == family
              }) else {
            result(FlutterError(code: "language", message: nil, details: nil))
            return
          }
          utterance.voice = voice
        }
        self.speech.stopSpeaking(at: .immediate)
        self.speech.speak(utterance)
        result(nil)
      }
    }
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}
