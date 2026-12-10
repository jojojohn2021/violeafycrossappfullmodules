import Contacts
import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  private let contactsChannelName = "com.leafymart/device_contacts"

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
        self?.handleLoadContacts(result: result)
      } else {
        result(FlutterMethodNotImplemented)
      }
    }
  }

  private func handleLoadContacts(result: @escaping FlutterResult) {
    let store = CNContactStore()
    let status = CNContactStore.authorizationStatus(for: .contacts)

    switch status {
    case .authorized:
      fetchContacts(store: store, result: result)
    case .notDetermined:
      store.requestAccess(for: .contacts) { [weak self] granted, _ in
        if granted {
          self?.fetchContacts(store: store, result: result)
        } else {
          DispatchQueue.main.async {
            result(["status": "denied"])
          }
        }
      }
    case .denied, .restricted:
      result(["status": "denied"])
    @unknown default:
      fetchContacts(store: store, result: result)
    }
  }

  private func fetchContacts(store: CNContactStore, result: @escaping FlutterResult) {
    DispatchQueue.global(qos: .userInitiated).async {
      let keys: [CNKeyDescriptor] = [
        CNContactGivenNameKey as CNKeyDescriptor,
        CNContactFamilyNameKey as CNKeyDescriptor,
        CNContactOrganizationNameKey as CNKeyDescriptor,
        CNContactPhoneNumbersKey as CNKeyDescriptor,
      ]
      let request = CNContactFetchRequest(keysToFetch: keys)
      var items: [[String: Any]] = []

      do {
        try store.enumerateContacts(with: request) { contact, _ in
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
          if !resolvedName.isEmpty || !phones.isEmpty {
            items.append(["name": resolvedName, "phones": phones])
          }
        }
        DispatchQueue.main.async {
          result(["status": "ok", "contacts": items])
        }
      } catch {
        DispatchQueue.main.async {
          result(["status": "error", "message": error.localizedDescription])
        }
      }
    }
  }
}
