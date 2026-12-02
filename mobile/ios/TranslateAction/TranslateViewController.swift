import ImageIO
import UIKit
import UniformTypeIdentifiers
import Vision

private func L(_ key: String) -> String { NSLocalizedString(key, comment: "") }

final class TranslateViewController: UIViewController {
    private let accent = UIColor(red: 0.66, green: 0.22, blue: 0.26, alpha: 1)
    private let stack = UIStackView()
    private let result = UILabel()
    private let status = UILabel()
    private let editor = UITextView()
    private let preview = UIImageView()
    private let markers = UIStackView()
    private let markerScroll = UIScrollView()
    private let languageStatus = UILabel()
    private var languageTask: URLSessionDataTask?
    private let languages = UIButton(type: .system)
    private var activeTask: URLSessionDataTask?
    private var target = "auto"
    private var request = UUID()
    private var scripts: [String] { ["vi-VN", "en-US", "zh-Hans", "zh-Hant", "ja-JP", "ko-KR"] }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemGroupedBackground
        let scroll = UIScrollView()
        scroll.keyboardDismissMode = .interactive
        scroll.translatesAutoresizingMaskIntoConstraints = false
        stack.axis = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scroll)
        scroll.addSubview(stack)
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 20),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -20),
            stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -20),
            stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -40)
        ])

        let heading = UILabel()
        heading.text = L("translateWithSwipelate")
        heading.font = .preferredFont(forTextStyle: .title2)
        heading.adjustsFontForContentSizeCategory = true
        let header = UIStackView(arrangedSubviews: [heading, button(L("close")) { [weak self] in self?.close() }])
        header.distribution = .equalSpacing
        stack.addArrangedSubview(header)
        result.font = .preferredFont(forTextStyle: .title3)
        result.adjustsFontForContentSizeCategory = true
        result.numberOfLines = 0
        result.accessibilityHint = L("translation")
        stack.addArrangedSubview(result)
        let attribution = UIImageView(image: UIImage(named: "google-translate.png"))
        attribution.contentMode = .scaleAspectFit
        attribution.heightAnchor.constraint(equalToConstant: 18).isActive = true
        attribution.accessibilityLabel = L("translationAttribution")
        attribution.isAccessibilityElement = true
        stack.addArrangedSubview(attribution)
        let copy = button(L("copy")) { [weak self] in
            guard let self = self, let text = result.text, !text.isEmpty else { return }
            UIPasteboard.general.string = text
            status.text = L("copied")
        }
        stack.addArrangedSubview(copy)

        languages.tintColor = accent
        languages.setTitle(L("targetAuto"), for: .normal)
        languages.showsMenuAsPrimaryAction = true
        setLanguages([("vi", L("languageVietnamese")), ("en", L("languageEnglish")), ("ja", L("languageJapanese")),
                      ("zh-CN", L("languageChineseSimplified")), ("zh-TW", L("languageChineseTraditional")),
                      ("ko", L("languageKorean")), ("fr", L("languageFrench")), ("de", L("languageGerman")),
                      ("th", L("languageThai")), ("es", L("languageSpanish"))])
        stack.addArrangedSubview(languages)
        languageStatus.numberOfLines = 0
        languageStatus.textColor = .secondaryLabel
        languageStatus.font = .preferredFont(forTextStyle: .footnote)
        languageStatus.isHidden = true
        stack.addArrangedSubview(languageStatus)
        preview.contentMode = .scaleAspectFit
        preview.heightAnchor.constraint(equalToConstant: 180).isActive = true
        preview.isHidden = true
        stack.addArrangedSubview(preview)
        markers.axis = .vertical
        markers.spacing = 4
        markerScroll.isHidden = true
        markerScroll.addSubview(markers)
        markers.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            markerScroll.heightAnchor.constraint(equalToConstant: 120),
            markers.topAnchor.constraint(equalTo: markerScroll.contentLayoutGuide.topAnchor),
            markers.bottomAnchor.constraint(equalTo: markerScroll.contentLayoutGuide.bottomAnchor),
            markers.leadingAnchor.constraint(equalTo: markerScroll.contentLayoutGuide.leadingAnchor),
            markers.trailingAnchor.constraint(equalTo: markerScroll.contentLayoutGuide.trailingAnchor),
            markers.widthAnchor.constraint(equalTo: markerScroll.frameLayoutGuide.widthAnchor)
        ])
        let source = UILabel()
        source.text = L("sourceText")
        source.font = .preferredFont(forTextStyle: .headline)
        stack.addArrangedSubview(source)
        editor.font = .preferredFont(forTextStyle: .body)
        editor.adjustsFontForContentSizeCategory = true
        editor.heightAnchor.constraint(equalToConstant: 105).isActive = true
        editor.layer.cornerRadius = 10
        editor.accessibilityLabel = L("editableSource")
        editor.delegate = self
        stack.addArrangedSubview(editor)
        stack.addArrangedSubview(button(L("translateWithGoogle")) { [weak self] in self?.translate() })
        stack.addArrangedSubview(markerScroll)
        status.numberOfLines = 0
        status.textColor = .secondaryLabel
        status.accessibilityTraits = .updatesFrequently
        stack.addArrangedSubview(status)
        loadLanguages()
        loadItem()
    }

    private func button(_ title: String, action: @escaping () -> Void) -> UIButton {
        var config = UIButton.Configuration.tinted()
        config.title = title
        config.titleLineBreakMode = .byWordWrapping
        config.baseForegroundColor = accent
        let button = UIButton(configuration: config, primaryAction: UIAction { _ in action() })
        button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        return button
    }

    private func setLanguages(_ entries: [(String, String)]) {
        let options = [("auto", L("vietnameseEnglish"))] + entries
        languages.menu = UIMenu(title: L("targetLanguage"), children: options.map { code, name in
            UIAction(title: name) { [weak self] _ in
                guard let self = self else { return }
                target = code
                languages.setTitle(L("targetPrefix") + name, for: .normal)
                if !editor.text.isEmpty { translate() }
            }
        })
    }

    private func loadLanguages() {
        guard let endpoint = Bundle.main.object(forInfoDictionaryKey: "SwipelateAPI") as? String,
              let url = URL(string: endpoint + "/v1/mobile/languages"), url.scheme == "https" else { return }
        var http = URLRequest(url: url, timeoutInterval: 12)
        http.setValue(Bundle.main.preferredLocalizations.first ?? "en", forHTTPHeaderField: "Accept-Language")
        languageTask = URLSession.shared.dataTask(with: http) { [weak self] data, response, _ in
            let code = (response as? HTTPURLResponse)?.statusCode
            let reply = data.flatMap { try? JSONDecoder().decode(LanguageReply.self, from: $0) }
            DispatchQueue.main.async {
                guard let self = self else { return }
                if code == 200, let entries = reply?.languages, !entries.isEmpty {
                    self.setLanguages(entries.map { ($0.language, $0.name) })
                    self.languageStatus.isHidden = true
                } else {
                    self.languageStatus.text = code == 404
                        ? L("serviceDisabled")
                        : L("languagesUnavailable")
                    self.languageStatus.isHidden = false
                }
            }
        }
        languageTask?.resume()
    }

    private func loadItem() {
        let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        if let provider = providers.first(where: { $0.hasItemConformingToTypeIdentifier(UTType.image.identifier) }) {
            status.text = L("openingImage")
            provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { [weak self] url, _ in
                let cgImage = url.flatMap(Self.downsample)
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    if let cgImage = cgImage {
                        let image = UIImage(cgImage: cgImage)
                        self.preview.image = image
                        self.preview.isHidden = false
                        self.recognize(cgImage)
                    } else {
                        self.status.text = L("sharedImageError")
                    }
                }
            }
        } else if let provider = providers.first(where: { $0.canLoadObject(ofClass: NSString.self) }) {
            _ = provider.loadObject(ofClass: NSString.self) { [weak self] item, _ in
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    guard let item = item as? String, !item.isEmpty else {
                        self.status.text = L("noSharedText")
                        return
                    }
                    self.editor.text = item
                    self.translate()
                }
            }
        } else {
            status.text = L("shareHint")
        }
    }

    private static func downsample(_ url: URL) -> CGImage? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        let options = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 2100
        ] as CFDictionary
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options)
    }

    private func recognize(_ image: CGImage) {
        status.text = L("recognizing")
        let preferred = scripts
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let recognition = VNRecognizeTextRequest()
            recognition.recognitionLevel = .accurate
            let supported = (try? recognition.supportedRecognitionLanguages()) ?? []
            let available = preferred.filter(supported.contains)
            if !available.isEmpty { recognition.recognitionLanguages = available }
            try? VNImageRequestHandler(cgImage: image).perform([recognition])
            let lines = (recognition.results ?? []).compactMap { $0.topCandidates(1).first?.string }
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.markers.arrangedSubviews.forEach { $0.removeFromSuperview() }
                for line in lines.prefix(40) {
                    let select = self.button(line) { [weak self] in
                        self?.editor.text = line
                        self?.invalidateResult()
                    }
                    select.titleLabel?.numberOfLines = 2
                    self.markers.addArrangedSubview(select)
                }
                self.markerScroll.isHidden = lines.isEmpty
                if self.editor.text.isEmpty { self.editor.text = lines.joined(separator: "\n") }
                self.status.text = lines.isEmpty ? L("noTextInImage") : ""
            }
        }
    }

    private func invalidateResult() {
        request = UUID()
        activeTask?.cancel()
        result.text = nil
        status.text = nil
    }

    private func translate() {
        let text = editor.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        guard text.unicodeScalars.count <= 5000 else {
            status.text = L("translationTooLong")
            return
        }
        guard let endpoint = Bundle.main.object(forInfoDictionaryKey: "SwipelateAPI") as? String,
              let url = URL(string: endpoint + "/v1/mobile/translate"), url.scheme == "https" else {
            status.text = L("serverNotConfigured")
            return
        }
        editor.resignFirstResponder()
        invalidateResult()
        let current = request
        var http = URLRequest(url: url, timeoutInterval: 24)
        http.httpMethod = "POST"
        http.setValue("application/json", forHTTPHeaderField: "Content-Type")
        http.setValue(Bundle.main.preferredLocalizations.first ?? "en", forHTTPHeaderField: "Accept-Language")
        http.httpBody = try? JSONSerialization.data(withJSONObject: ["items": [text], "source": "auto", "target": target])
        status.text = L("translating")
        activeTask = URLSession.shared.dataTask(with: http) { [weak self] data, httpResponse, error in
            let code = (httpResponse as? HTTPURLResponse)?.statusCode
            let response = data.flatMap { try? JSONDecoder().decode(ApiReply.self, from: $0) }
            DispatchQueue.main.async {
                guard let self = self, self.request == current else { return }
                if code == 404 {
                    self.status.text = L("serviceDisabled")
                    return
                }
                if error != nil {
                    self.status.text = L("extensionNeedsNetwork")
                    return
                }
                guard let code = code, (200..<300).contains(code) else {
                    self.status.text = response?.error ?? L("serviceRetry")
                    return
                }
                self.result.text = response?.translations?.first?.text
                self.status.text = self.result.text == nil ? response?.error ?? L("connectionRetry") : L("googleResult")
            }
        }
        activeTask?.resume()
    }

    private func close() {
        languageTask?.cancel()
        activeTask?.cancel()
        extensionContext?.completeRequest(returningItems: nil)
    }

    private struct LanguageReply: Decodable {
        struct Entry: Decodable { let language: String; let name: String }
        let languages: [Entry]
    }

    private struct ApiReply: Decodable {
        struct Entry: Decodable { let text: String }
        let translations: [Entry]?
        let error: String?
    }
}

extension TranslateViewController: UITextViewDelegate {
    func textViewDidChange(_ textView: UITextView) { invalidateResult() }
}
