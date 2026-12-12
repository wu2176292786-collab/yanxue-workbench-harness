// Offline macOS development probe. No permissions or network client required.
import Foundation
import Vision

struct Line: Encodable { let text: String; let confidence: Float }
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
        observation.topCandidates(1).first.map { Line(text: $0.string, confidence: $0.confidence) }
    }
    FileHandle.standardOutput.write(try JSONEncoder().encode(lines))
} catch {
    FileHandle.standardError.write(Data("Local OCR failed\n".utf8))
    exit(1)
}
