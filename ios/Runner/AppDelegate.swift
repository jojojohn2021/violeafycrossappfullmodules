import Contacts
import ContactsUI
import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate, CNContactPickerDelegate {
  private let contactsChannelName = "com.leafymart/device_contacts"
  private var contactsChannel: FlutterMethodChannel?
  private var pendingContactsResult: FlutterResult?

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    let channel = FlutterMethodChannel(
      name: contactsChannelName,
      binaryMessenger: engineBridge.applicationRegistrar.messenger()
    )
    channel.setMethodCallHandler { [weak self] call, result in
      if call.method == "loadContacts" {
        self?.presentSystemContactPicker(result: result)
      } else {
        result(FlutterMethodNotImplemented)
      }
    }
    contactsChannel = channel
  }

  /// Presents Apple's zero-permission ContactsUI picker (CNContactPickerViewController).
  /// Returns only the single contact explicitly selected by the user without accessing
  /// or requesting permission for the full address book.
  private func presentSystemContactPicker(result: @escaping FlutterResult) {
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      if let previous = self.pendingContactsResult {
        previous(["status": "cancelled"])
        self.pendingContactsResult = nil
      }

      guard let presenter = self.topMostViewController() else {
        result([
          "status": "error",
          "message": "Unable to open contact picker right now. You can enter details manually."
        ])
        return
      }

      self.pendingContactsResult = result
      let picker = CNContactPickerViewController()
      picker.delegate = self
      picker.displayedPropertyKeys = [
        CNContactGivenNameKey,
        CNContactFamilyNameKey,
        CNContactOrganizationNameKey,
        CNContactPhoneNumbersKey,
      ]
      presenter.present(picker, animated: true, completion: nil)
    }
  }

  private func topMostViewController() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .filter { $0.activationState == .foregroundActive }
    let root = scenes.first?.windows.first(where: { $0.isKeyWindow })?.rootViewController
      ?? UIApplication.shared.windows.first(where: { $0.isKeyWindow })?.rootViewController
    var current = root
    while let presented = current?.presentedViewController {
      current = presented
    }
    return current
  }

  func contactPicker(_ picker: CNContactPickerViewController, didSelect contact: CNContact) {
    guard let result = pendingContactsResult else { return }
    pendingContactsResult = nil

    let fullName = [contact.givenName, contact.familyName]
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
      .joined(separator: " ")
    let resolvedName = fullName.isEmpty
      ? contact.organizationName.trimmingCharacters(in: .whitespacesAndNewlines)
      : fullName
    let phones = contact.phoneNumbers
      .map { $0.value.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }

    if resolvedName.isEmpty && phones.isEmpty {
      result([
        "status": "error",
        "message": "Selected contact has no name or phone number. You can enter details manually."
      ])
      return
    }

    result([
      "status": "ok",
      "isSingleSelection": true,
      "contacts": [
        ["name": resolvedName, "phones": phones]
      ]
    ])
  }

  func contactPickerDidCancel(_ picker: CNContactPickerViewController) {
    guard let result = pendingContactsResult else { return }
    pendingContactsResult = nil
    result(["status": "cancelled"])
  }
}
