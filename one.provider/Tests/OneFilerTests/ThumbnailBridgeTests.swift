import XCTest
import FileProvider
import OneFilerCore
@testable import OneFilerExtension

final class ThumbnailBridgeTests: XCTestCase {
    private let pngBytes = Data([0x89, 0x50, 0x4E, 0x47])

    private func bridge(_ response: @escaping (String, [String: Any]) throws -> Any) throws -> ONEBridge {
        try ONEBridge(config: ONEInstanceConfig(name: "Fixture"), invoke: { bytes in
            let request = try XCTUnwrap(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
            let operation = try XCTUnwrap(request["operation"] as? String)
            let params = try XCTUnwrap(request["request"] as? [String: Any])
            return try JSONSerialization.data(withJSONObject: ["requestId": request["requestId"]!,
                "success": true,
                "result": ["jsonrpc": "2.0", "id": NSNull(), "result": try response(operation, params)]])
        }, close: {})
    }

    private func folder(named name: String) -> ONEObject {
        var item = ONEObject(id: "Contacts/\(name)", name: name, type: .folder)
        item.path = "/Contacts/\(name)"
        return item
    }

    func testFetchThumbnailDecodesBase64ContentAndMIME() async throws {
        var seenPath: String?
        let client = try bridge { operation, params in
            XCTAssertEqual(operation, "filer:fetchThumbnail")
            seenPath = params["path"] as? String
            return ["content": self.pngBytes.base64EncodedString(), "mime": "image/png"]
        }
        let thumbnail = try await client.fetchThumbnail(for: folder(named: "Alice"))
        XCTAssertEqual(seenPath, "/Contacts/Alice")
        XCTAssertEqual(thumbnail?.data, pngBytes)
        XCTAssertEqual(thumbnail?.mimeType, "image/png")
    }

    func testFetchThumbnailReturnsNilWhenTheMountHasNone() async throws {
        let client = try bridge { _, _ in NSNull() }
        let thumbnail = try await client.fetchThumbnail(for: folder(named: "Bob"))
        XCTAssertNil(thumbnail)
    }

    func testFetchThumbnailReturnsNilWhenTheRuntimePredatesTheMethod() async throws {
        let client = try ONEBridge(config: ONEInstanceConfig(name: "Fixture"), invoke: { bytes in
            let request = try XCTUnwrap(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
            XCTAssertEqual(request["operation"] as? String, "filer:fetchThumbnail")
            return try JSONSerialization.data(withJSONObject: ["requestId": request["requestId"]!,
                "success": true,
                "result": ["jsonrpc": "2.0", "id": NSNull(),
                           "error": ["code": -32601, "message": "Method not found"]]])
        }, close: {})
        let thumbnail = try await client.fetchThumbnail(for: folder(named: "Cara"))
        XCTAssertNil(thumbnail)
    }

    func testFetchThumbnailRejectsMalformedPayloads() async throws {
        let client = try bridge { _, _ in ["content": "!!!not-base64!!!", "mime": "image/png"] }
        await XCTAssertThrowsErrorAsync(try await client.fetchThumbnail(for: folder(named: "Dan")))
        let nonObjectClient = try bridge { _, _ in "not-an-object" }
        await XCTAssertThrowsErrorAsync(try await nonObjectClient.fetchThumbnail(for: folder(named: "Dan")))
    }
}

/// XCTest has no async-throws XCTAssert; poll the throwing expression instead.
private func XCTAssertThrowsErrorAsync(_ expression: @autoclosure () async throws -> Any?) async {
    do {
        _ = try await expression()
        XCTFail("Expected an error to be thrown")
    } catch {
        // Expected.
    }
}
