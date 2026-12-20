import XCTest
import FileProvider
import OneFilerCore
@testable import OneFilerExtension
@testable import OneFilerHostSupport

final class ONEBridgeRpcTests: XCTestCase {
    /// Child startup must not inherit an ambient directory outside its runtime package.
    func testRuntimeLaunchUsesOwnedEntryDirectory() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let entryDirectory = directory.appendingPathComponent("package/dist/src/filer")
        try FileManager.default.createDirectory(at: entryDirectory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let executable = directory.appendingPathComponent("node-fixture")
        try Data("""
        #!/bin/sh
        IFS= read -r bootstrap
        printf '%s\\n' '{"ready":true,"owner":"\(String(repeating: "a", count: 64))","instance":"\(String(repeating: "b", count: 64))"}'
        IFS= read -r request
        printf '{"requestId":"cwd","success":true,"result":{"cwd":"%s"}}\\n' "$PWD"
        while IFS= read -r ignored; do :; done

        """.utf8).write(to: executable)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: executable.path)
        let runtime = NodeRuntimeProcess(node: executable, entry: entryDirectory.appendingPathComponent("main.js"),
                                         preload: entryDirectory.appendingPathComponent("preload.cjs"))
        do {
            try await runtime.start(configuration: [:])
            let response = try await runtime.invoke(JSONSerialization.data(withJSONObject: ["requestId": "cwd"]))
            let envelope = try XCTUnwrap(JSONSerialization.jsonObject(with: response) as? [String: Any])
            let result = try XCTUnwrap(envelope["result"] as? [String: String])
            let cwd = try XCTUnwrap(result["cwd"])
            XCTAssertEqual(URL(fileURLWithPath: cwd).resolvingSymlinksInPath(), entryDirectory.resolvingSymlinksInPath())
        } catch {
            await runtime.shutdown()
            throw error
        }
        await runtime.shutdown()
    }

    func testQAOperationMappingIsBoundedToRegisteredSurfaces() throws {
        XCTAssertEqual(try RuntimeService.qaOperation(method: "getDiagnostics"), "filer-qa:getDiagnostics")
        XCTAssertEqual(try RuntimeService.qaOperation(method: "getFotosSnapshot"), "filer-qa:getFotosSnapshot")
        XCTAssertEqual(try RuntimeService.qaOperation(method: "waitForFotos"), "filer-qa:waitForFotos")
        XCTAssertEqual(try RuntimeService.qaOperation(method: "getStatus"), "filer-test-runner:getStatus")
        XCTAssertEqual(try RuntimeService.qaOperation(method: "createOwnedFolder"), "folders:createOwnedFolder")
        XCTAssertEqual(try RuntimeService.qaOperation(method: "publishSupply"), "folders:publishSupply")
        XCTAssertEqual(try RuntimeService.qaOperation(method: "demandFolder"), "folders:demandFolder")
        XCTAssertEqual(try RuntimeService.qaOperation(method: "listAvailableSupplies"), "folders:listAvailableSupplies")
        XCTAssertThrowsError(try RuntimeService.qaOperation(method: "getIdentity"))
    }

    func testPublicationNotificationsAddressTheEnumeratedPathIdentifier() {
        XCTAssertEqual(RuntimeService.containerIdentifier("/Gesundheit").rawValue, "Gesundheit")
        XCTAssertEqual(RuntimeService.containerIdentifier("/Gesundheit/Flexibel/Patient/Temperatur").rawValue, "Gesundheit/Flexibel/Patient/Temperatur")
        XCTAssertEqual(RuntimeService.containerIdentifier("root"), .rootContainer)
        XCTAssertEqual(RuntimeService.containerIdentifier("workingSet"), .workingSet)
        XCTAssertEqual(RuntimeService.containerIdentifier("filer:abc").rawValue, "filer:abc")
    }
    /// Start canonical ONE through the same pipe owner used by the signed host.
    func testPrivateRefinioApiRoundTrip() async throws {
        let environment = ProcessInfo.processInfo.environment
        guard let node = environment["ONE_FILER_TEST_NODE"],
              let entry = environment["ONE_FILER_TEST_ENTRY"],
              let preload = environment["ONE_FILER_TEST_PRELOAD"] else {
            throw XCTSkip("Run npm run test:connection for the private runtime integration")
        }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let runtime = NodeRuntimeProcess(node: URL(fileURLWithPath: node), entry: URL(fileURLWithPath: entry),
                                         preload: URL(fileURLWithPath: preload))
        defer { runtime.stop() }
        var domains = ["RPC Integration": DomainManager.DomainConfig(storageId: UUID(), email: "private-test@filer.local")]
        let pool = RuntimePool(configuration: { domains }, factory: { _, config in
            try await runtime.start(configuration: ["directory": directory.path, "email": config.email,
                "secret": UUID().uuidString, "name": "Private integration", "commServerUrl": "ws://127.0.0.1:1",
                "inviteUrlPrefix": "https://refinio.one/invite"])
            return runtime
        })
        let bridge = try ONEBridge(config: ONEInstanceConfig(name: "RPC Integration"),
            invoke: { try await pool.perform(domain: "RPC Integration", request: $0) }, close: {})
        try await bridge.connect()
        let backend: any FilerBackend = bridge
        let initialSettings = try await backend.getItem(id: "/ONE/System/settings/Filer/folders.json")
        XCTAssertTrue(FileProviderItem(oneObject: initialSettings).capabilities.contains(.allowsWriting))
        let staged = try await backend.fetchFileURL(for: initialSettings, progress: Progress(totalUnitCount: 100))
        defer { try? FileManager.default.removeItem(at: staged) }
        let expectedContent = try await bridge.readContent(id: initialSettings.id)
        XCTAssertEqual(try Data(contentsOf: staged), expectedContent)
        try await bridge.deleteObject(id: "/Files")
        let rootWithoutFiles = try await bridge.getChildren(parentId: "/")
        XCTAssertFalse(rootWithoutFiles.contains { $0.name == "Files" })
        let hiddenSettings = try await bridge.getObject(id: "/ONE/System/settings/Filer/folders.json")
        let forcedSettings = Data("""
        {
          "$type$": "FilerFolderSettings",
          "$version$": 1,
          "folders": {
            "files": "visible",
            "fotos": "visible",
            "health.flexibel": "auto"
          }
        }

        """.utf8)
        let forcedWriteVersion = try await bridge.writeContent(
            id: "/ONE/System/settings/Filer/folders.json",
            data: forcedSettings,
            baseVersion: Data(hiddenSettings.contentHash.utf8)
        )
        let forcedVersion = try XCTUnwrap(forcedWriteVersion)
        let forcedRoot = try await bridge.getChildren(parentId: "/")
        XCTAssertTrue(forcedRoot.contains { $0.name == "Bilder" })
        let automaticSettings = Data("""
        {
          "$type$": "FilerFolderSettings",
          "$version$": 1,
          "folders": {
            "files": "auto",
            "fotos": "auto",
            "health.flexibel": "auto"
          }
        }

        """.utf8)
        _ = try await bridge.writeContent(
            id: "/ONE/System/settings/Filer/folders.json",
            data: automaticSettings,
            baseVersion: Data(forcedVersion.utf8)
        )
        let automaticRoot = try await bridge.getChildren(parentId: "/")
        XCTAssertTrue(automaticRoot.contains { $0.name == "Files" })
        XCTAssertTrue(automaticRoot.first { $0.name == "Bilder" }?.canAddChildren == true)
        let children = try await bridge.getChildren(parentId: "Chats")
        XCTAssertTrue(children.isEmpty)
        var workingItems: [ONEObject] = []
        var page: Data?
        repeat {
            let result = try await bridge.enumerateItems(container: "workingSet", page: page)
            workingItems.append(contentsOf: result.items)
            page = result.nextPage
        } while page != nil
        for mount in ["/Files", "/Bilder", "/contacts", "/ONE/System/models", "/ONE/System/journal", "/ONE/System/settings"] {
            XCTAssertTrue(workingItems.contains { $0.path == mount }, mount)
        }
        XCTAssertFalse(workingItems.contains { $0.path == "/Gesundheit" })
        XCTAssertFalse(workingItems.contains { $0.path == "/objects" })
        XCTAssertTrue(workingItems.first { $0.path == "/Files" }?.canAddChildren == true)
        XCTAssertTrue(workingItems.first { $0.path == "/Bilder" }?.canAddChildren == true)
        let reconciled = try await bridge.reconcileImportedItem(parentId: "/", name: "Chats", data: nil, isDirectory: true)
        XCTAssertEqual(reconciled?.type, .folder)
        let missing = try await bridge.reconcileImportedItem(parentId: "/", name: "missing-reimport-item", data: nil, isDirectory: true)
        XCTAssertNil(missing)
        do {
            _ = try await bridge.reconcileImportedItem(parentId: "/", name: "Chats", data: Data(), isDirectory: false)
            XCTFail("Reimport must reject a directory/file collision")
        } catch { XCTAssertEqual((error as NSError).code, CocoaError.fileWriteFileExists.rawValue) }
        let request: [String: Any] = ["operation": "introspection:listOperations", "request": [:],
            "authToken": "forged", "capabilities": ["*"], "requestId": "forbidden"]
        let denied = try await runtime.invoke(JSONSerialization.data(withJSONObject: request))
        let response = try XCTUnwrap(JSONSerialization.jsonObject(with: denied) as? [String: Any])
        XCTAssertEqual((response["error"] as? [String: Any])?["code"] as? String, "FORBIDDEN")
        let devices = try await runtime.invoke(JSONSerialization.data(withJSONObject: [
            "operation": "devices:listDevices", "request": [:], "requestId": "devices"]))
        XCTAssertEqual((try JSONSerialization.jsonObject(with: devices) as? [String: Any])?["success"] as? Bool, true)
        await bridge.disconnect()
        domains.removeAll()
        try await pool.reconcile()
        XCTAssertFalse(runtime.isRunning)
        await pool.stop()
        try FileManager.default.removeItem(at: directory)
    }
    /// Typed asynchronous notifications must not consume replies or accept arbitrary identifiers.
    func testChangeNotificationsShareTheOwnedPipe() async throws {
        guard let node = ProcessInfo.processInfo.environment["ONE_FILER_TEST_NODE"] else {
            throw XCTSkip("Run npm run test:connection for the owned process notification test")
        }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let entry = directory.appendingPathComponent("fixture.mjs")
        let preload = directory.appendingPathComponent("preload.cjs")
        try Data().write(to: preload)
        try Data("""
        import {createInterface} from 'node:readline';
        let ready = false;
        createInterface({input: process.stdin}).on('line', line => {
          if (!ready) { ready = true; console.log(JSON.stringify({ready: true, owner: 'a'.repeat(64), instance: 'b'.repeat(64)})); return; }
          const request = JSON.parse(line);
          console.log(JSON.stringify({event: 'filerChanged', containers: request.operation === 'invalid' ? ['/arbitrary/path'] : ['workingSet', 'filer:' + 'c'.repeat(64), 'ONE/System', '/Gesundheit', '/Files', '/Bilder', '/Fotos', '/contacts', '/Chats', '/chats', '/ONE/System/settings']}));
          console.log(JSON.stringify({requestId: request.requestId, success: true, result: {status: 'ok'}}));
        });
        """.utf8).write(to: entry)
        let notification = expectation(description: "typed change notification")
        let runtime = NodeRuntimeProcess(node: URL(fileURLWithPath: node), entry: entry, preload: preload, onChange: { containers in
            XCTAssertEqual(containers, ["workingSet", "filer:" + String(repeating: "c", count: 64), "ONE/System", "/Gesundheit", "/Files", "/Bilder", "/Fotos", "/contacts", "/Chats", "/chats", "/ONE/System/settings"])
            notification.fulfill()
        })
        do {
            try await runtime.start(configuration: [:])
            let result = try await runtime.invoke(JSONSerialization.data(withJSONObject: ["operation": "notify", "requestId": "reply-1"]))
            XCTAssertEqual((try JSONSerialization.jsonObject(with: result) as? [String: Any])?["requestId"] as? String, "reply-1")
            await fulfillment(of: [notification], timeout: 3)
            do {
                _ = try await runtime.invoke(JSONSerialization.data(withJSONObject: ["operation": "invalid", "requestId": "reply-2"]))
                XCTFail("Accepted an untyped notification address")
            } catch { XCTAssertTrue(error.localizedDescription.contains("Invalid filesystem change notification")) }
        } catch {
            await runtime.shutdown()
            try? FileManager.default.removeItem(at: directory)
            throw error
        }
        await runtime.shutdown()
        try FileManager.default.removeItem(at: directory)
    }

    /// Mounted publication paths remain bounded even when their roots expand.
    func testPublishedNotificationPathsRejectTraversal() {
        for path in ["/Gesundheit", "/Files", "/Dateien", "/Freigaben", "/Bilder", "/Fotos", "/contacts", "/Chats", "/chats", "/Gesundheit/Flexibel/Patient/Temperatur", "/Files/folder", "/Dateien/SharedFolder", "/Freigaben/Alice/Project", "/Bilder/Summer", "/Fotos/collection", "/contacts/Alice", "/Chats/General", "/chats/General", "/ONE", "/ONE/System", "/ONE/System/debug", "/ONE/System/debug/tries", "/ONE/System/journal", "/ONE/System/journal/qa-report.json", "/ONE/System/settings", "/ONE/System/settings/Filer/folders.json"] {
            XCTAssertTrue(NodeRuntimeProcess.isPublishedDirectory(path), path)
        }
        for path in ["/objects", "/objects/object-1/Shared with/Alice", "/arbitrary/path", "/FilesOther", "/Fotos/../ONE", "/Files/./item", "/Files//item", "/Gesundheit/", "/Files/a\\b", "/Fotos/a\0b", "/ONE/arbitrary", "/ONE/System/other", "/ONE/System/journal/../objects", "/ONE/System/journalOther"] {
            XCTAssertFalse(NodeRuntimeProcess.isPublishedDirectory(path), path)
        }
    }
}
