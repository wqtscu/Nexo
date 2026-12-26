import Foundation
import NaturalLanguage

/// Line-delimited local worker, invoked by the literature index without a window.
enum LocalTextEmbeddings {
    private static func language(for text: String) -> NLLanguage? {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        if text.range(of: #"[\p{Script=Kana}\p{Script=Hiragana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}]"#, options: .regularExpression) != nil { return nil }
        if text.range(of: #"\p{Script=Han}"#, options: .regularExpression) != nil { return .simplifiedChinese }
        guard text.range(of: #"[A-Za-z]"#, options: .regularExpression) != nil else { return nil }
        if text.count >= 40 {
            let recognizer = NLLanguageRecognizer()
            recognizer.processString(text)
            if let detected = recognizer.dominantLanguage, detected != .english,
               (recognizer.languageHypotheses(withMaximum: 1)[detected] ?? 0) > 0.8 { return nil }
        }
        return .english
    }
    static func run() {
        let languages: [NLLanguage] = [.english, .simplifiedChinese]
        let models = Dictionary(uniqueKeysWithValues: languages.compactMap { language in
            NLEmbedding.sentenceEmbedding(for: language).map { (language, $0) }
        })
        let spaces = models.mapValues { "\($0.revision)/\($0.dimension)" }
        let signature = spaces.map { "\($0.key.rawValue)/\($0.value)" }.sorted().joined(separator: ",")
        while let line = readLine() {
            autoreleasepool {
                do {
                    let texts = try JSONDecoder().decode([String].self, from: Data(line.utf8))
                    guard texts.count <= 96, texts.allSatisfy({ $0.utf8.count <= 24000 }) else {
                        throw CocoaError(.coderInvalidValue)
                    }
                    let vectors: [Any] = texts.map { text in
                        guard let language = language(for: text), let model = models[language], let version = spaces[language],
                              let vector = model.vector(for: text), vector.count == model.dimension else { return NSNull() }
                        let norm = sqrt(vector.reduce(0) { $0 + $1 * $1 })
                        guard norm.isFinite, norm > 0 else { return NSNull() }
                        let raw = vector.map { Float($0 / norm).bitPattern.littleEndian }
                        let encoded = raw.withUnsafeBytes { Data($0).base64EncodedString() }
                        return ["space": "\(language.rawValue)/\(version)", "vector": encoded]
                    }
                    let packet: [String: Any] = ["encoder": "apple-sentence-v1|"+signature, "available": !models.isEmpty, "vectors": vectors]
                    var data = try JSONSerialization.data(withJSONObject: packet)
                    data.append(10)
                    FileHandle.standardOutput.write(data)
                } catch {
                    FileHandle.standardOutput.write(Data("{\"error\":\"invalid embedding request\"}\n".utf8))
                }
            }
        }
    }
}
