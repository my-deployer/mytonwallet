
import WalletContext

public enum SendMode {
    case regular
    
    case sendNft, burnNft, returnTestCard
    
    /// Read-only mode, all values are set, start from the confirmation screen
    case sellToMoonpay
            
    public var isNftRelated: Bool { self == .burnNft || self == .sendNft || self == .returnTestCard }
}

public struct SendPrefilledValues {
    public let mode: SendMode
    public let address: String?
    public let amount: BigInt?
    public let token: String?
    public let jetton: String?
    public let commentOrMemo: String?
    public let binaryPayload: String?
    public let nfts: [ApiNft]?
    public let stateInit: String?
    /// The form fills the most it can send of the token, as its Max button does, instead of `amount`
    public let isMaxAmount: Bool
    /// For a send that comes from outside the app's own screens: a link, a scanned code, the Agent or a shortcut. Confirm
    /// asks for the passcode itself, whatever the remembered session and biometrics allow.
    public let requiresPasscode: Bool
    
    public init(mode: SendMode = .regular, address: String? = nil, amount: BigInt? = nil, token: String? = nil, jetton: String? = nil,
                commentOrMemo: String? = nil, binaryPayload: String? = nil, nfts: [ApiNft]? = nil, stateInit: String? = nil,
                isMaxAmount: Bool = false, requiresPasscode: Bool = false) {
        self.mode = mode
        self.address = address
        self.amount = amount
        self.token = token
        self.jetton = jetton
        self.commentOrMemo = commentOrMemo
        self.binaryPayload = binaryPayload
        self.nfts = nfts
        self.stateInit = stateInit
        self.isMaxAmount = isMaxAmount
        self.requiresPasscode = requiresPasscode
    }
}
