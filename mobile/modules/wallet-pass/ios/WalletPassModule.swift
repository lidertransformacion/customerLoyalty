import ExpoModulesCore
import PassKit

/// «Add to Apple Wallet» for a signed .pkpass the web app fetched with the member's session.
/// The pass never touches the disk: it goes from the page to PassKit in memory.
public class WalletPassModule: Module {
  private var pending: Promise?

  public func definition() -> ModuleDefinition {
    Name("WalletPass")

    Function("canAddPasses") { () -> Bool in
      PKAddPassesViewController.canAddPasses()
    }

    AsyncFunction("addPass") { (base64: String, promise: Promise) in
      guard let data = Data(base64Encoded: base64, options: .ignoreUnknownCharacters) else {
        promise.reject("ERR_PASS_DATA", "The pass is not valid base64")
        return
      }
      let pass: PKPass
      do {
        pass = try PKPass(data: data)
      } catch {
        promise.reject("ERR_PASS_INVALID", "The pass could not be read: \(error.localizedDescription)")
        return
      }
      if PKPassLibrary().containsPass(pass) {
        promise.resolve(true)
        return
      }
      guard let controller = PKAddPassesViewController(pass: pass),
            let presenter = self.topViewController() else {
        promise.reject("ERR_PASS_UI", "Apple Wallet is not available on this device")
        return
      }
      self.pending = promise
      controller.delegate = self.delegate
      self.delegate.onFinish = { [weak self] in
        let added = PKPassLibrary().containsPass(pass)
        self?.pending?.resolve(added)
        self?.pending = nil
      }
      presenter.present(controller, animated: true)
    }
    .runOnQueue(.main)
  }

  private let delegate = Delegate()

  private final class Delegate: NSObject, PKAddPassesViewControllerDelegate {
    var onFinish: (() -> Void)?
    func addPassesViewControllerDidFinish(_ controller: PKAddPassesViewController) {
      controller.dismiss(animated: true) { [weak self] in
        self?.onFinish?()
        self?.onFinish = nil
      }
    }
  }

  private func topViewController() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let window = scenes.flatMap { $0.windows }.first { $0.isKeyWindow }
    var top = window?.rootViewController
    while let presented = top?.presentedViewController { top = presented }
    return top
  }
}
