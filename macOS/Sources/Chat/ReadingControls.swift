import AppKit
import CryptoKit
import CoreText
import PDFKit
import SwiftUI

enum PDFQuoteLocator {
  struct Match {
    let selection: PDFSelection
    let isPartial: Bool
  }

  struct Anchor: Equatable {
    let range: NSRange
    let pageHash: String
    var dictionary: [String:Any] {["offset":range.location,"length":range.length,"pageHash":pageHash]}

    init?(text: String, range: NSRange?, quote: String) {
      guard let range, range.location != NSNotFound, range.length > 0, let span=Range(range,in:text),
            PDFQuoteLocator.sameReaderText(String(text[span]),quote) else {return nil}
      self.range=range
      pageHash=Self.hash(text)
    }
    init?(_ stored: [String:Any]) {
      guard let start=stored["offset"] as? Int, let length=stored["length"] as? Int,
            start>=0,start<=Int(Int32.max),length>0,length<=24000,
            let hash=stored["pageHash"] as? String,hash.count==64 else {return nil}
      range=NSRange(location:start,length:length)
      pageHash=hash
    }
    func match(page: PDFPage, quote: String) -> Match? {
      guard let text=page.string, NSMaxRange(range)<=text.utf16.count,
            Self.hash(text)==pageHash,let selection=page.selection(for:range),let found=selection.string,
            PDFQuoteLocator.sameReaderText(found,quote) else {return nil}
      return Match(selection:selection,isPartial:false)
    }
    private static func hash(_ text:String)->String {
      SHA256.hash(data:Data(text.utf8)).map{String(format:"%02x",$0)}.joined()
    }
  }

  private struct Normalized {
    let text: NSString
    let offsets: [NSRange]

    init(_ source: String, wordHyphens: Bool, preserveWrapHyphens: Bool = false) {
      var text = ""
      var offsets: [NSRange] = []
      let chars = Array(source.unicodeScalars)
      let space = CharacterSet.whitespacesAndNewlines
      let letters = CharacterSet.letters
      var offset = 0
      for (index, scalar) in chars.enumerated() {
        let width = scalar.value > 0xffff ? 2 : 1
        defer { offset += width }
        if scalar == "\u{00ad}" || scalar == "\u{200b}" { continue }
        if space.contains(scalar) {
          // Do not join two separately positioned numbers into one.
          if index > 0, CharacterSet.decimalDigits.contains(chars[index-1]),
             let next = chars[(index + 1)...].first(where: { !space.contains($0) }),
             CharacterSet.decimalDigits.contains(next) {
            text += " "
            offsets.append(NSRange(location: offset, length: width))
          }
          continue
        }
        // A letter-only line wrap may insert a hyphen. Signs, decimal points
        // and hyphens next to numbers are kept in both matching passes.
        if scalar == "-" || scalar == "‐" || scalar == "‑" {
          let previous = index > 0 ? chars[index - 1] : nil
          let next = chars[(index + 1)...].firstIndex { !space.contains($0) }
          if let previous, letters.contains(previous), let next, letters.contains(chars[next]),
             wordHyphens || (!preserveWrapHyphens && chars[(index + 1)..<next].contains(where: CharacterSet.newlines.contains)) {
            continue
          }
        }
        let folded = String(scalar).precomposedStringWithCompatibilityMapping
          .folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive],
                   locale: Locale(identifier: "en_US_POSIX"))
        let value = folded.replacingOccurrences(of: "‐", with: "-")
          .replacingOccurrences(of: "‑", with: "-")
          .replacingOccurrences(of: "’", with: "'")
          .replacingOccurrences(of: "‘", with: "'")
          // Different PDF text extractors expose the same printed hydrate dot
          // as a bullet or a legacy font character. The range still uses the
          // untouched PDFKit string and UTF-16 offsets.
          .replacingOccurrences(of: "\u{0081}", with: "·")
          .replacingOccurrences(of: "•", with: "·")
        text += value
        for _ in value.utf16 { offsets.append(NSRange(location: offset, length: width)) }
      }
      self.text = text as NSString
      self.offsets = offsets
    }
  }

  // PDFKit character ranges are UTF-16. Page text from the index can have
  // different line breaks or ligatures, so offsets from the index cannot be reused.
  struct PageIndex {
    private let source: Normalized
    private let unjoined: Normalized?
    private let wordHyphens: Bool
    init(_ text: String) { self.init(text, wordHyphens: false) }
    init(_ text: String, wordHyphens: Bool) {
      self.wordHyphens = wordHyphens
      source = Normalized(text, wordHyphens: wordHyphens)
      // PDFKit keeps the line break in e.g. "LAF-\nLCO", whereas the paper
      // index may flatten it to "LAF- LCO". A printed wrap may also be soft.
      unjoined = wordHyphens || text.range(of: #"[-‐‑][ \t]*[\n\r]"#, options: .regularExpression) == nil
        ? nil : Normalized(text, wordHyphens: false, preserveWrapHyphens: true)
    }

    func ranges(of quote: String) -> [NSRange] {
      let joined = ranges(of: quote, in: source, preserveWrapHyphens: false)
      guard let unjoined else { return joined }
      let printed = ranges(of: quote, in: unjoined, preserveWrapHyphens: true)
      return Array(Set(joined + printed)).sorted { $0.location < $1.location }
    }

    private func ranges(of quote: String, in source: Normalized, preserveWrapHyphens: Bool) -> [NSRange] {
      let target = Normalized(quote, wordHyphens: wordHyphens, preserveWrapHyphens: preserveWrapHyphens).text as String
      guard !target.isEmpty else { return [] }
      let matches: [NSRange]
      if let alternative = PDFQuoteLocator.ligaturePattern(quote, preserveWrapHyphens: preserveWrapHyphens, wordHyphens: wordHyphens) {
        matches = alternative.matches(in: source.text as String, range: NSRange(location: 0, length: source.text.length)).map(\.range)
      } else {
        var literal: [NSRange] = [], start = 0
        while start < source.text.length {
          let match = source.text.range(of: target, options: .literal, range: NSRange(location: start, length: source.text.length-start))
          if match.location == NSNotFound { break }
          literal.append(match)
          start = NSMaxRange(match)
        }
        matches = literal
      }
      return matches.map { match in
        let first = source.offsets[match.location], last = source.offsets[NSMaxRange(match)-1]
        return NSRange(location:first.location,length:NSMaxRange(last)-first.location)
      }
    }
  }

  // Some embedded fonts paint ligatures correctly but PDFKit omits their text.
  // Only a printed ligature may be absent. Digits, units and neighboring letters remain literal.
  private static func ligaturePattern(_ indexed: String, preserveWrapHyphens: Bool = false, wordHyphens: Bool = false,
                                      captureOmissions: Bool = false) -> NSRegularExpression? {
    let publisherLigatures: [UnicodeScalar: String] = ["\u{e103}": "fi", "\u{e104}": "fl", "\u{e09d}": "ft"]
    let ligatures = CharacterSet(charactersIn: "\u{FB00}"..."\u{FB06}")
        .union(CharacterSet(charactersIn: "\u{e103}\u{e104}\u{e09d}"))
    guard indexed.rangeOfCharacter(from: ligatures) != nil else { return nil }
    let anchors = indexed.unicodeScalars.filter { !ligatures.contains($0) && CharacterSet.alphanumerics.contains($0) }
    guard anchors.count >= 5 else { return nil }
    var pattern = "", chunk = ""
    func escaped(_ text: String) -> String {
      NSRegularExpression.escapedPattern(for: Normalized(text, wordHyphens: wordHyphens, preserveWrapHyphens: preserveWrapHyphens).text as String)
    }
    for scalar in indexed.unicodeScalars {
      if ligatures.contains(scalar) {
        let printed = escaped(String(scalar))
        let forms = publisherLigatures[scalar].map { printed + "|" + escaped($0) } ?? printed
        let optional = "(?:" + forms + ")?"
        pattern += escaped(chunk) + (captureOmissions ? "(" + optional + ")" : optional)
        chunk = ""
      } else {
        chunk.unicodeScalars.append(scalar)
      }
    }
    return try? NSRegularExpression(pattern: pattern + escaped(chunk))
  }

  // Identify the exact UTF-16 position after an omitted printed ligature.
  // The rest of the text must match the already anchored selection.
  static func omittedLigatureOffsets(in selected: String, quote: String) -> Set<Int> {
    for (joinWords, preserveWraps) in [(false, false), (false, true), (true, false)] {
      guard let pattern = ligaturePattern(quote, preserveWrapHyphens: preserveWraps, wordHyphens: joinWords,
                                          captureOmissions: true) else { return [] }
      let native = Normalized(selected, wordHyphens: joinWords, preserveWrapHyphens: preserveWraps)
      let range = NSRange(location:0,length:native.text.length)
      guard let match = pattern.firstMatch(in:native.text as String,options:.anchored,range:range),
            match.range == range else { continue }
      return Set((1..<match.numberOfRanges).compactMap { index in
        let omitted = match.range(at:index)
        guard omitted.length == 0, omitted.location > 0, omitted.location < native.offsets.count else { return nil }
        return native.offsets[omitted.location].location
      })
    }
    return []
  }

  static func sameReaderText(_ indexed: String, _ selected: String) -> Bool {
    let actual = Normalized(selected, wordHyphens: false).text
    let exact = Normalized(indexed, wordHyphens: false).text
    guard actual.length > 0 else { return false }
    if exact.isEqual(to: actual as String) { return true }
    if let pattern = ligaturePattern(indexed) {
      let range = NSRange(location: 0, length: actual.length)
      if pattern.firstMatch(in: actual as String, options: .anchored, range: range)?.range == range { return true }
    }
    guard indexed.contains(where: \.isNewline) || selected.contains(where: \.isNewline) else {return false}
    let printed = Normalized(selected, wordHyphens: false, preserveWrapHyphens: true).text
    let quote = Normalized(indexed, wordHyphens: false, preserveWrapHyphens: true).text
    return quote.isEqual(to: printed as String)
  }

  static func comparisonKey(_ text: String) -> String {
    Normalized(text, wordHyphens: false).text as String
  }

  static func standaloneHeading(_ quote: String, in source: NSString, matches: [NSRange]) -> NSRange? {
    let headings=matches.filter { range in
      NSMaxRange(range)<=source.length && sameReaderText(quote,source.substring(with:source.lineRange(for:range)))
    }
    return headings.count==1 ? headings.first : nil
  }

  // PDFKit may put the charge of an ion on a separate text-layer line.
  // Keep UTF-16 offsets and every digit. Only join the break if both glyphs
  // touch on the printed line (CO3 followed by a raised 2−, for example).
  static func printedChemicalCharges(_ source: String, on page: PDFPage) -> [(base:NSRange,charge:NSRange)] {
    let text=source as NSString
    let pattern=try! NSRegularExpression(pattern:#"(?<![A-Za-z0-9])((?:[A-Z][a-z]?\d*)+\d)[ \t]*[\r\n]+[ \t]*(\d{0,2}[+−⁺⁻-])"#)
    return pattern.matches(in:source,range:NSRange(location:0,length:text.length)).compactMap { match in
      let left=match.range(at:1), right=match.range(at:2)
      guard let base=page.selection(for:NSRange(location:NSMaxRange(left)-1,length:1))?.bounds(for:page),
            let charge=page.selection(for:NSRange(location:right.location,length:1))?.bounds(for:page),
            !base.isEmpty, !charge.isEmpty, abs(charge.minX-base.maxX)<=2,
            abs(charge.midY-base.midY)<min(base.height,charge.height)*0.5 else { return nil }
      return (left,right)
    }
  }

  static func joinedChemicalCharges(_ source: String, on page: PDFPage) -> String {
    let corrected=NSMutableString(string:source)
    for (base,charge) in printedChemicalCharges(source,on:page) {
      let gap=NSRange(location:NSMaxRange(base),length:charge.location-NSMaxRange(base))
      corrected.replaceCharacters(in:gap,with:String(repeating:"\u{200b}",count:gap.length))
    }
    return corrected as String
  }

  // The index can split digits in a printed bibliography page range (e.g. 6 2–66).
  // Change only the two page fields of a volume, pages and year suffix. The
  // author, title, venue, volume, complete page numbers and year must all match.
  private static func joinedBibliographyPages(_ entry: String) -> String? {
    let source = entry as NSString
    let pattern = #"\b[0-9]{1,5}(?:\([0-9]+\))?\s*[:,]\s*([0-9](?:[ \t]?[0-9]){0,5})\s*[-–—]\s*([0-9](?:[ \t]?[0-9]){0,5})\s*\((?:18|19|20)[0-9]{2}\)\.?\s*$"#
    guard let detail = try? NSRegularExpression(pattern: pattern),
          let hit = detail.firstMatch(in: entry, range: NSRange(location: 0, length: source.length)),
          source.substring(to: hit.range.location).split(whereSeparator: { $0.isWhitespace }).count >= 5 else { return nil }
    let joined = NSMutableString(string: entry)
    for group in [2, 1] {
      let range = hit.range(at: group)
      let digits = source.substring(with: range).filter { !$0.isWhitespace }
      joined.replaceCharacters(in: range, with: digits)
    }
    return (joined as String) == entry ? nil : joined as String
  }

  // A model name ending in a digit can touch a raised citation in PDFKit
  // while the index puts a space before the citation. Check the actual
  // baseline and font of every digit before accepting the joined text.
  static func superscriptMatch(_ quote: String, on page: PDFPage, index: PageIndex) -> NSRange? {
    let typed = quote as NSString
    let pattern = #"\b([\p{L}][\p{L}\d-]*[0-9])([ \t]+)([0-9]{1,3})(?=[,.;:)])"#
    guard let expression = try? NSRegularExpression(pattern: pattern) else { return nil }
    let groups = expression.matches(in: quote, range: NSRange(location: 0, length: typed.length))
    guard !groups.isEmpty, groups.count <= 8 else { return nil }
    let joined = NSMutableString(string: quote)
    for group in groups.reversed() { joined.deleteCharacters(in: group.range(at: 2)) }
    let spans = index.ranges(of: joined as String)
    guard spans.count == 1, let styled = page.attributedString, styled.string == page.string else { return nil }
    let text = styled.string as NSString
    let baseline = NSAttributedString.Key(kCTBaselineOffsetAttributeName as String)
    func offset(at position: Int) -> CGFloat {
      let native = styled.attribute(baseline, at: position, effectiveRange: nil)
      let value = native ?? styled.attribute(.baselineOffset, at: position, effectiveRange: nil)
      return CGFloat((value as? NSNumber)?.doubleValue ?? 0)
    }
    for group in groups {
      let base = typed.substring(with: group.range(at: 1))
      let callout = typed.substring(with: group.range(at: 3))
      let token = text.range(of: base + callout, options: .literal, range: spans[0])
      guard token.location != NSNotFound, token == text.range(of: base + callout, options: [.literal, .backwards], range: spans[0]) else { return nil }
      let first = token.location + base.utf16.count
      guard let type = styled.attribute(.font, at: first - 1, effectiveRange: nil) as? NSFont else { return nil }
      let bodyBaseline = offset(at: first - 1)
      for digit in first..<NSMaxRange(token) {
        guard let font = styled.attribute(.font, at: digit, effectiveRange: nil) as? NSFont,
              font.pointSize < type.pointSize * 0.9, offset(at: digit) - bodyBaseline > type.pointSize * 0.12 else { return nil }
      }
    }
    return spans[0]
  }

  // Some table footnotes have the second line inserted between two runs of
  // the first. Require every word in consecutive, individually unique runs,
  // then prove their order on the printed lines. Highlight only these runs.
  static func reorderedProseRuns(_ quote: String, on page: PDFPage, index: PageIndex,
                                 allowColumnWrap: Bool = false) -> [PDFSelection]? {
    let words = quote.split(whereSeparator: { $0.isWhitespace })
    guard (8...(allowColumnWrap ? 180 : 45)).contains(words.count), page.rotation == 0 else { return nil }
    let crop = page.bounds(for: .cropBox)
    var start = 0, parts: [PDFSelection] = [], spans: [NSRange] = [], lines: [CGRect] = []
    while start < words.count && parts.count < 4 {
      let tail = words[start...]
      let terminal = !parts.isEmpty && tail.count==1 && tail.first?.last==":" && (tail.first?.count ?? 0)>=7
      var low = terminal ? 1 : 2, high = tail.count
      var length = 0, matches: [NSRange] = []
      while low <= high {
        let size = (low + high) / 2
        let found = index.ranges(of: words[start..<(start + size)].joined(separator: " "))
        if found.isEmpty { high = size - 1 }
        else { length = size; matches = found; low = size + 1 }
      }
      guard matches.count == 1, matches[0].length >= 8,
            !spans.contains(where: { NSIntersectionRange($0, matches[0]).length > 0 }),
            let part = page.selection(for: matches[0]) else { return nil }
      let rects = part.selectionsByLine().map { $0.bounds(for: page) }
      guard !rects.isEmpty, rects.allSatisfy({ !$0.isEmpty && $0.intersects(page.bounds(for: .cropBox)) }) else { return nil }
      lines.append(contentsOf: rects)
      spans.append(matches[0]); parts.append(part); start += length
    }
    guard start == words.count, parts.count > 1 else { return nil }
    for (previous, next) in zip(lines, lines.dropFirst()) {
      let lineHeight = max(previous.height, next.height)
      let drop = previous.midY - next.midY
      // A figure legend can wrap between columns anywhere on the sheet.
      if allowColumnWrap && drop < -lineHeight && previous.midX < crop.midX &&
         next.midX > crop.midX && next.minX > previous.maxX + 3 { continue }
      if abs(drop) <= 0.45 * lineHeight {
        let gap = next.minX - previous.maxX
        guard gap >= -lineHeight * 0.3 && gap <= lineHeight * 2.5 else { return nil }
      } else {
        guard drop > 0, drop <= 2 * lineHeight, next.minX <= previous.maxX else { return nil }
      }
    }
    return parts
  }

  static func readerMatch(page: PDFPage, quote: String, context: String, heading: Bool = false) -> Match? {
    guard let raw = page.string else { return nil }
    let index = PageIndex(raw)
    var candidates = index.ranges(of:quote)
    if candidates.isEmpty, quote.range(of:#"\d\d[+−⁺⁻-]"#,options:.regularExpression) != nil {
      let joined=joinedChemicalCharges(raw,on:page)
      if joined != raw { candidates=PageIndex(joined).ranges(of:quote) }
    }
    func visible(_ range:NSRange) -> PDFSelection? {
      guard NSMaxRange(range) <= page.numberOfCharacters, let part=page.selection(for:range),
            part.bounds(for:page).intersects(page.bounds(for:.cropBox)) else { return nil }
      return part
    }
    if !context.isEmpty {
      var parents=index.ranges(of:context)
      if heading, parents.count>1, let title=standaloneHeading(context,in:raw as NSString,matches:parents) {
        parents=[title]
      }
      if parents.count == 1 {
        let within=candidates.filter { NSIntersectionRange(parents[0],$0) == $0 }
        if within.count == 1, let part=visible(within[0]) { return Match(selection:part,isPartial:false) }
        if !candidates.isEmpty, let part=visible(parents[0]) { return Match(selection:part,isPartial:true) }
      }
    }
    if candidates.count == 1, let part=visible(candidates[0]) { return Match(selection:part,isPartial:false) }
    // A two-column reference list may expose all item numbers in a separate PDFKit run.
    // Require the entire unnumbered citation, including its authors and year, to match once.
    if let marker = quote.range(of: #"^\s*(?:\[\d{1,4}[a-z]?\]|\d{1,4}[a-z]?[.)])\s+(?=[\p{L}’'\- ]+,\s*\p{Lu}\.)"#, options: .regularExpression),
       quote.range(of: #"\b(?:18|19|20)\d{2}\b"#, options: .regularExpression) != nil {
      let entry = String(quote[marker.upperBound...])
      for candidate in [entry, joinedBibliographyPages(entry)].compactMap({ $0 }) {
        let hits = index.ranges(of: candidate)
        if hits.count == 1, let part = visible(hits[0]) { return Match(selection:part,isPartial:false) }
      }
    }
    if let run = superscriptMatch(quote, on: page, index: index), let part = visible(run) {
      return Match(selection: part, isPartial: false)
    }
    if quote.rangeOfCharacter(from: .decimalDigits) == nil,
       let runs = reorderedProseRuns(quote, on: page, index: index), let first = runs.first {
      for part in runs.dropFirst() { first.add(part) }
      return Match(selection: first, isPartial: true)
    }
    return match(page:page,quote:quote)
  }

  static func match(page: PDFPage, quote: String) -> Match? {
    guard let raw = page.string, !quote.isEmpty else { return nil }
    let strict = Normalized(raw, wordHyphens: false)
    lazy var loose = Normalized(raw, wordHyphens: true)
    let crop = page.bounds(for: .cropBox)
    func locate(_ fragment: String, minimum: Int) -> (NSRange, PDFSelection)? {
      guard fragment.unicodeScalars.filter(CharacterSet.alphanumerics.contains).count >= minimum else { return nil }
      for wordHyphens in [false,true] {
        let source = wordHyphens ? loose : strict
        let target = Normalized(fragment, wordHyphens: wordHyphens).text as String
        guard !target.isEmpty else { continue }
        let range = source.text.range(of: target, options: .literal)
        guard range.location != NSNotFound else { continue }
        let later = range.location + 1
        let remaining = NSRange(location: later, length: source.text.length - later)
        guard source.text.range(of: target, options: .literal, range: remaining).location == NSNotFound
        else { return nil }
        let first = source.offsets[range.location], last = source.offsets[NSMaxRange(range) - 1]
        let span = NSRange(location: first.location, length: NSMaxRange(last) - first.location)
        guard NSMaxRange(span) <= page.numberOfCharacters, let part = page.selection(for: span),
              let selected = part.string,
              Normalized(selected, wordHyphens: wordHyphens).text as String == target,
              part.pages.count == 1, part.bounds(for: page).intersects(crop) else { continue }
        return (span, part)
      }
      return nil
    }

    if let (_, selection) = locate(quote, minimum: 8) {
      return Match(selection: selection, isPartial: false)
    }
    // A different reading order or a clipped text line can invalidate a long
    // quote. Show only intact, unique fragments on the cited page.
    let sentences = quote.replacingOccurrences(of: #"(?<=[.!?。！？])[ \t]+"#,
                                                with: "\n", options: .regularExpression)
    let fragments = sentences.split(whereSeparator: { $0.isNewline }).sorted {
      if $0.count == $1.count { return $0 < $1 }
      return $0.count > $1.count
    }
    var combined: PDFSelection?
    var ranges: [NSRange] = []
    for fragment in fragments.prefix(40) {
      guard let (range, part) = locate(String(fragment), minimum: 24),
            !ranges.contains(where: { NSIntersectionRange($0, range).length > 0 }) else { continue }
      ranges.append(range)
      if let combined { combined.add(part) } else { combined = part }
      if ranges.count >= 8 { break }
    }
    return combined.map { Match(selection: $0, isPartial: true) }
  }

  static func selection(page: PDFPage, quote: String) -> PDFSelection? {
    match(page: page, quote: quote)?.selection
  }
}
