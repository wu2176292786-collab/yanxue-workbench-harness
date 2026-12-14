// Offline macOS development probe. No permissions or network client required.
import Foundation
import Vision

struct Box: Encodable { let x: Double; let y: Double; let w: Double; let h: Double }
struct Line: Encodable { let text: String; let confidence: Float; let box: Box }
do {
    guard CommandLine.arguments.count == 2 else {
        throw NSError(domain: "LocalOCR", code: 1)
    }
    let input = URL(fileURLWithPath: CommandLine.arguments[1])
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = .accurate
    req.recognitionLanguages = ["zh-Hans", "en-US"]
    req.usesLanguageCorrection = false
    try VNImageRequestHandler(url: input, options: [:]).perform([req])
    let lines = (req.results ?? []).compactMap { observation in
        let b = observation.boundingBox
        return observation.topCandidates(1).first.map {
            Line(text: $0.string, confidence: $0.confidence, box: Box(x: b.minX, y: b.minY, w: b.width, h: b.height))
        }
    }
    FileHandle.standardOutput.write(try JSONEncoder().encode(lines))
} catch {
    FileHandle.standardError.write(Data("Local OCR failed\n".utf8))
    exit(1)
}
