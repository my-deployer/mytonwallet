import Foundation
import WebKit
import WalletContext
import WalletCoreTypes

extension Api {
    
    public static func subscribeNotifications(props: ApiSubscribeNotificationsProps) async throws -> ApiSubscribeNotificationsResult {
        try await bridge.callApi("subscribeNotifications", props, decoding: ApiSubscribeNotificationsResult.self)
    }

    public static func setNewsNotifications(props: ApiSetNewsNotificationsProps) async throws -> ApiSetNewsNotificationsResult {
        try await bridge.callApi("setNewsNotifications", props, decoding: ApiSetNewsNotificationsResult.self)
    }

    public static func unsubscribeNotifications(props: ApiUnsubscribeNotificationsProps) async throws -> Any? {
        try await bridge.callApiRaw("unsubscribeNotifications", props)
    }
}


// MARK: - Types

struct ApiNotificationRemovalContext: Encodable, Sendable {
    var userToken: String?
    var temporaryAccountIds: [String]
}

public struct ApiSubscribeNotificationsProps: Encodable, Sendable {
    public let userToken: String
    public let platform: NativePlatform
    public let langCode: String
    public let accountIds: [String]
    public let accountTitles: [String: String]
    public let replaceAll: Bool
    public var preferencesByAccountId: [String: [String: Bool]]?
    public var isMarketingEnabled: Bool?
    public var permissionStatus: String?

    public init(userToken: String, platform: NativePlatform, langCode: String, accountIds: [String], accountTitles: [String: String], replaceAll: Bool = false) {
        self.replaceAll = replaceAll
        self.userToken = userToken
        self.platform = platform
        self.langCode = langCode
        self.accountIds = accountIds
        self.accountTitles = accountTitles
    }
}

public struct ApiSubscribeNotificationsResult: Decodable, Sendable {
    public let ok: Bool
    public let accountIds: [String]
    public let arePreferencesApplied: Bool?
}


public enum NativePlatform: String, Equatable, Hashable, Codable, Sendable {
    case ios = "ios"
    case android = "android"
}

public struct ApiUnsubscribeNotificationsProps: Encodable, Sendable {
    public let userToken: String
    public let accountIds: [String]

    public init(userToken: String, accountIds: [String]) {
        self.userToken = userToken
        self.accountIds = accountIds
    }
}

public struct ApiSetNewsNotificationsProps: Encodable, Sendable {
    public let mode: AgentNewsNotificationSettings.Mode
    public let userToken: String
    public let platform: NativePlatform
    public let langCode: String
    public let digestHour: Int
    public let digestMinute: Int
    public let timeZone: String

    public init(
        mode: AgentNewsNotificationSettings.Mode,
        userToken: String,
        platform: NativePlatform,
        langCode: String,
        digestHour: Int,
        digestMinute: Int,
        timeZone: String
    ) {
        self.mode = mode
        self.userToken = userToken
        self.platform = platform
        self.langCode = langCode
        self.digestHour = digestHour
        self.digestMinute = digestMinute
        self.timeZone = timeZone
    }
}

public struct ApiSetNewsNotificationsResult: Decodable, Sendable {
    public let ok: Bool
}
