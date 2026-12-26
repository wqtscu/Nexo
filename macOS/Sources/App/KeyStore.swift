import Foundation
import Security
import LocalAuthentication

enum KeyStore {
    private static let operationLock=NSRecursiveLock()
    enum Lookup:Sendable {
        case saved(String)
        case missing
        case unavailable
    }

    private static var service:String {
        if IsolatedQA.enabled {return "studio.voltfigure.isolated-qa"}
        if StoreConfiguration.enabled {return Bundle.main.bundleIdentifier ?? "studio.nexo.store"}
        return "studio.voltfigure.native"
    }
    private static func query(_ provider:String,interactive:Bool)->[String:Any] {
        let context=LAContext()
        context.interactionNotAllowed = !interactive
        return [kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:service,
                kSecAttrAccount as String:provider,kSecUseAuthenticationContext as String:context]
    }
    // Legacy macOS Keychain ACL evaluation can wait for SecurityAgent even when
    // LAContext is noninteractive. Keep all Security IPC off the UI thread.
    static func readAsync(provider:String,interactive:Bool=false) async -> Lookup {
        await Task.detached(priority:.userInitiated){read(provider:provider,interactive:interactive)}.value
    }
    static func saveAsync(_ value:String,provider:String) async throws {
        try await Task.detached(priority:.userInitiated){try save(value,provider:provider)}.value
    }
    static func deleteAsync(provider:String) async throws {
        try await Task.detached(priority:.userInitiated){try delete(provider:provider)}.value
    }
    static func read(provider:String,interactive:Bool=false)->Lookup {
        operationLock.lock();defer{operationLock.unlock()}
        // Existing macOS login-keychain items use legacy ACLs. LAContext alone
        // does not suppress their SecurityAgent prompt. This process-local flag
        // is restored before another read/write; it changes no system policy.
        var allowed=DarwinBoolean(true)
        SecKeychainGetUserInteractionAllowed(&allowed)
        if !interactive,SecKeychainSetUserInteractionAllowed(false) != errSecSuccess{return .unavailable}
        defer{if !interactive {SecKeychainSetUserInteractionAllowed(allowed.boolValue)}}
        var match=query(provider,interactive:interactive)
        match[kSecReturnData as String]=true
        match[kSecMatchLimit as String]=kSecMatchLimitOne
        var result:CFTypeRef?
        switch SecItemCopyMatching(match as CFDictionary,&result) {
        case errSecItemNotFound:return .missing
        case errSecSuccess:
            guard let data=result as? Data,let value=String(data:data,encoding:.utf8),!value.isEmpty else{return .unavailable}
            return .saved(value)
        default:return .unavailable
        }
    }
    static func save(_ value:String,provider:String)throws {
        operationLock.lock();defer{operationLock.unlock()}
        let match=query(provider,interactive:true)
        let attributes=[kSecValueData as String:Data(value.utf8)]
        let status=SecItemUpdate(match as CFDictionary,attributes as CFDictionary)
        let result=status == errSecItemNotFound
            ? SecItemAdd(match.merging(attributes) {_,new in new} as CFDictionary,nil) : status
        guard result == errSecSuccess else{throw failure("系统钥匙串未能保存密钥。",result)}
    }
    static func delete(provider:String)throws {
        operationLock.lock();defer{operationLock.unlock()}
        let status=SecItemDelete(query(provider,interactive:true) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else{throw failure("系统钥匙串未能移除密钥。",status)}
    }
    private static func failure(_ message:String,_ status:OSStatus)->NSError {
        NSError(domain:NSOSStatusErrorDomain,code:Int(status),userInfo:[NSLocalizedDescriptionKey:message])
    }
}
