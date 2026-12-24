// 用系統內建的 WebKit（WKWebView）開一個網址，直到被結束為止。
// 參數：網址、資料區 UUID；環境變數 MASTER_KEY：base64 的 16 位元組。
import AppKit
import WebKit

final class Delegate: NSObject, WKNavigationDelegate {
    // WebKit 把 CryptoKey 寫進 IndexedDB 前會用一把主金鑰包起來，預設存在使用者的鑰匙圈。
    // 這個非公開的回呼讓測試自己提供臨時主金鑰，不去動鑰匙圈。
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
