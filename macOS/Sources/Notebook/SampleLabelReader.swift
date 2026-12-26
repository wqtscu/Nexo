import Foundation
import ImageIO
import Vision

/// Decode machine-readable labels from an archived image without opening a window.
enum SampleLabelReader {
    static func run() {
        do {
            let limit = 12 * 1024 * 1024
            var data = Data()
            while data.count <= limit {
                let part = FileHandle.standardInput.readData(ofLength: min(65536,limit+1-data.count))
                if part.isEmpty { break }
                data.append(part)
            }
            guard data.count <= limit,
                  let source = CGImageSourceCreateWithData(data as CFData, nil),
                  let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: 2400,
                  ] as CFDictionary) else { throw CocoaError(.fileReadCorruptFile) }
            let request = VNDetectBarcodesRequest()
            request.symbologies = [.qr, .dataMatrix]
            try VNImageRequestHandler(cgImage: image).perform([request])
            let values = (request.results ?? []).compactMap { observation -> String? in
                guard let payload = observation.payloadStringValue, payload.utf8.count <= 240 else { return nil }
                return payload
            }
            FileHandle.standardOutput.write(try JSONEncoder().encode(values))
        } catch {
            FileHandle.standardOutput.write(Data("null".utf8))
        }
    }
}
