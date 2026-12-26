import Foundation

enum StoreConfiguration {
    #if NEXO_STORE
    static let enabled = true
    #else
    static let enabled = false
    #endif

    static let noticeSections: [[String]] = {
        guard let file=Bundle.main.url(forResource:"StorePrivacy",withExtension:"txt"),
              let text=try? String(contentsOf:file,encoding:.utf8) else{return []}
        return text.components(separatedBy:"\n\n").map {
            $0.split(whereSeparator: \.isNewline).map(String.init)
        }.filter { !$0.isEmpty }
    }()

    static var privacyPolicyURL: URL? {
        webURL(for:"NexoPrivacyPolicyURL",schemes:["https"])
    }

    static var supportURL: URL? {
        webURL(for:"NexoSupportURL",schemes:["http","https"])
    }

    private static func webURL(for key:String,schemes:Set<String>)->URL? {
        guard let value=Bundle.main.object(forInfoDictionaryKey:key) as? String,
              value.rangeOfCharacter(from:CharacterSet.whitespacesAndNewlines.union(.controlCharacters))==nil,
              let components=URLComponents(string:value),let scheme=components.scheme?.lowercased(),schemes.contains(scheme),
              let host=components.host,!host.isEmpty,components.user==nil,components.password==nil,
              components.port.map({(1...65535).contains($0)}) ?? true else {return nil}
        return components.url
    }
}

enum IsolatedQA {
    #if NEXO_ISOLATED_QA
    static let enabled=true
    #else
    static let enabled=(Bundle.main.bundleIdentifier ?? "").hasPrefix("studio.voltfigure.isolated-qa")
    #endif
}
