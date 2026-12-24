// Opens one address in the WebKit of the system (WKWebView) until it is ended.
// Arguments: address, UUID of the data store. Environment: MASTER_KEY, 16 bytes in base64.
import AppKit
import WebKit

final class Delegate: NSObject, WKNavigationDelegate {
    // WebKit wraps a CryptoKey with a master key before it goes into IndexedDB. By default that is in the keychain.
    // This non-public callback lets the test give a temporary one, so that the keychain stays untouched.
    @objc(_webCryptoMasterKeyForWebView:completionHandler:)
    func webCryptoMasterKey(for webView: WKWebView, completionHandler: @escaping (Data?) -> Void) {
        FileHandle.standardError.write("master key requested\n".data(using: .utf8)!)
        completionHandler(Data(base64Encoded: ProcessInfo.processInfo.environment["MASTER_KEY"]!))
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let configuration = WKWebViewConfiguration()
configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: UUID(uuidString: CommandLine.arguments[2])!)
let webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 400, height: 300), configuration: configuration)
let delegate = Delegate()
webView.navigationDelegate = delegate
webView.load(URLRequest(url: URL(string: CommandLine.arguments[1])!))
app.run()
