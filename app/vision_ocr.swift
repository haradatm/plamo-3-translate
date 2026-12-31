import Foundation
import Vision

struct OCRResult: Codable {
    let text: String
    let lines: [String]
}

func runOCR(imagePath: String, languages: [String]) throws -> OCRResult {
    let url = URL(fileURLWithPath: imagePath)
    var recognizedLines: [String] = []
    var ocrError: Error?

    let request = VNRecognizeTextRequest { req, err in
        if let err = err {
            ocrError = err
            return
        }
        guard let observations = req.results as? [VNRecognizedTextObservation] else { return }
        for obs in observations {
            if let candidate = obs.topCandidates(1).first {
                recognizedLines.append(candidate.string)
            }
        }
    }

    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.recognitionLanguages = languages.isEmpty ? ["en-US", "ja-JP"] : languages

    let handler = VNImageRequestHandler(url: url, options: [:])
    try handler.perform([request])

    if let err = ocrError {
        throw err
    }

    return OCRResult(text: recognizedLines.joined(separator: "\n"), lines: recognizedLines)
}

let args = CommandLine.arguments
if args.count < 2 {
    fputs("Usage: vision_ocr <image_path> [lang1,lang2,...]\n", stderr)
    exit(1)
}

let imagePath = args[1]
let langs: [String] = args.count >= 3
    ? args[2].split(separator: ",").map { String($0).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    : []

do {
    let result = try runOCR(imagePath: imagePath, languages: langs)
    let encoder = JSONEncoder()
    let data = try encoder.encode(result)
    if let jsonStr = String(data: data, encoding: .utf8) {
        print(jsonStr)
    }
} catch {
    fputs("OCR error: \(error.localizedDescription)\n", stderr)
    exit(2)
}
