import AppKit
import CoreText
import PDFKit

struct PDFInlineFormulaTypography {
    enum Script { case subscripted, raised }

    struct Mark {
        var range: NSRange
        let script: Script
    }

    struct Destination {
        let page: Int
        let point: CGPoint
    }

    struct Link {
        var range: NSRange
        let destination: Destination
    }

    struct Layout {
        var text: String
        var marks: [Mark] = []
        var tokens: [NSRange] = []
        var links: [Link] = []
        var integralBounds: [Int:NSRange] = [:]

        mutating func keepIntegral(_ range:NSRange, at source:Int) {
            let span=integralBounds[source].map { NSUnionRange($0,range) } ?? range
            integralBounds[source]=span
            tokens.append(span)
        }

        mutating func append(_ next: Layout) {
            let offset = text.utf16.count
            func shifted(_ range: NSRange) -> NSRange { NSRange(location:range.location+offset,length:range.length) }
            marks.append(contentsOf:next.marks.map { Mark(range:shifted($0.range),script:$0.script) })
            tokens.append(contentsOf:next.tokens.map(shifted))
            links.append(contentsOf:next.links.map { Link(range:shifted($0.range),destination:$0.destination) })
            for (source,range) in next.integralBounds { keepIntegral(shifted(range),at:source) }
            text += next.text
        }
    }

    private struct Reference {
        let range: NSRange
        let key: String
        let raised: Bool
        let destination: Destination?
    }

    private static let elements = Set("H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og".split(separator:" ").map(String.init))
    private static let count = #"[0-9₀-₉xyzδₓᵧ]+(?:[./][0-9₀-₉]+|[ \t]*[+−–₋-][ \t]*[0-9₀-₉xyzδₓᵧ]+){0,3}"#
    private static let atom = #"[A-Z][a-z]?(?:[ \t]*\#(count))?"#
    private static let group = #"(?:\#(atom)|\((?:\#(atom)){1,12}\)(?:[ \t]*\#(count))?)"#
    private static let compound = #"(?:\#(group)){1,18}"#
    private static let formula = try! NSRegularExpression(pattern:
        #"(?<![\p{Latin}\p{N}])\#(compound)(?:[·∙⋅•][ \t]*[0-9]{0,3}\#(compound)){0,3}(?![\p{Latin}\p{N}]|[.,]\d)"#)
    private static let quantities = try! NSRegularExpression(pattern:#"(?:[A-Z][a-z]?|\))([ \t]*)(\#(count))|[A-Z][a-z]?"#)
    private static let ion = try! NSRegularExpression(
        pattern:#"(?<![\p{Latin}\p{N}])([A-Z][a-z]?)([ \t]*[0-9¹²³⁰⁴-⁹]{0,3}[+−⁺⁻])(?![\p{Latin}\p{N}])"#)
    private static let number = #"[0-9¹²³⁰⁴-⁹]{1,4}(?:[ \t]*[,，;–−-][ \t]*[0-9¹²³⁰⁴-⁹]{1,4})*"#
    private static let citation = try! NSRegularExpression(
        pattern:#"(?<![\d.])(?:\[|［)?\#(number)(?:\]|］)?(?!\d|[.,]\d)"#)
    private static let baseline = NSAttributedString.Key(rawValue:kCTBaselineOffsetAttributeName as String)

    private let references: [Reference]
    private struct PrintedScript {
        let source: NSRange
        let pattern: NSRegularExpression
        let script: Script
        let integral: Int?
    }
    private let printedScripts: [PrintedScript]

    private static func printedScripts(in raw:String, page:PDFPage, attributed:NSAttributedString?) -> [PrintedScript] {
        let text=raw as NSString, whole=NSRange(location:0,length:raw.utf16.count)
        func bounds(_ range:NSRange) -> CGRect {
            page.selection(for:NSRange(location:range.location,length:1))?.bounds(for:page) ?? .null
        }
        func literal(_ range:NSRange) -> String { NSRegularExpression.escapedPattern(for:text.substring(with:range)) }
        var found:[PrintedScript]=[]
        for (base,charge) in PDFQuoteLocator.printedChemicalCharges(raw,on:page) {
            let pattern=literal(base)+"[ \\t]*("+literal(charge)+")"
            found.append(PrintedScript(source:charge,pattern:try! NSRegularExpression(pattern:pattern),script:.raised,integral:nil))
        }
        if let attributed, attributed.string==raw {
            // Reuse a publisher's lowered letter run in a matching variable (E_DFT, C_v).
            attributed.enumerateAttribute(baseline,in:whole) { value,range,_ in
                guard range.location>0, range.length<=10, let shift=value as? NSNumber,
                      let font=attributed.attribute(.font,at:range.location-1,effectiveRange:nil) as? NSFont,
                      let sub=attributed.attribute(.font,at:range.location,effectiveRange:nil) as? NSFont,
                      sub.pointSize<font.pointSize*0.93,
                      shift.doubleValue < ((attributed.attribute(baseline,at:range.location-1,effectiveRange:nil) as? NSNumber)?.doubleValue ?? 0)-font.pointSize*0.06 else { return }
                let base=text.substring(with:NSRange(location:range.location-1,length:1))
                let letters=text.substring(with:range)
                guard base.range(of:#"^[A-Z]$"#,options:.regularExpression) != nil,
                      letters.range(of:#"^[a-zA-Z]+$"#,options:.regularExpression) != nil else { return }
                let rest=text.substring(from:NSMaxRange(range)).prefix(while:{ $0.isASCII && $0.isLetter })
                let pattern="(?<![A-Za-z])"+base+"("+letters+")"+rest+"(?![A-Za-z])"
                found.append(PrintedScript(source:range,pattern:try! NSRegularExpression(pattern:pattern),script:.subscripted,integral:nil))
            }
        }
        let integrals=try! NSRegularExpression(pattern:#"([∫∑])\s*(\d{1,5})[ \t]*[\r\n]+[ \t]*(\d{1,5})\s*([A-Za-z]+)"#)
        for match in integrals.matches(in:raw,range:whole) {
            let upper=match.range(at:2), lower=match.range(at:3)
            let high=bounds(upper), low=bounds(lower)
            guard !high.isEmpty, !low.isEmpty, abs(high.minX-low.minX)<=2,
                  high.midY>low.midY+0.35, high.midY-low.midY<max(high.height,low.height) else { continue }
            let a=literal(match.range(at:1))+"\\s*("+literal(upper)+")"
            let b="(?<![0-9])("+literal(lower)+")\\s*"+literal(match.range(at:4))
            found.append(PrintedScript(source:upper,pattern:try! NSRegularExpression(pattern:a),script:.raised,integral:match.range.location))
            found.append(PrintedScript(source:lower,pattern:try! NSRegularExpression(pattern:b),script:.subscripted,integral:match.range.location))
        }
        return found
    }

    init(page: PDFPage) {
        guard let raw = page.string else { references = []; printedScripts=[]; return }
        let text = raw as NSString
        let attributed = page.attributedString
        printedScripts=Self.printedScripts(in:raw,page:page,attributed:attributed)
        let links = page.annotations.compactMap { annotation -> (CGRect,Destination)? in
            guard let action = annotation.action as? PDFActionGoTo,
                  let destinationPage = action.destination.page, let doc = page.document else { return nil }
            let index = doc.index(for:destinationPage)
            guard index >= 0, index < doc.pageCount else { return nil }
            return (annotation.bounds,Destination(page:index,point:action.destination.point))
        }
        references = Self.citation.matches(in:raw,range:NSRange(location:0,length:text.length)).compactMap { match in
            let range = match.range
            let literal = text.substring(with:range)
            let end = NSMaxRange(range)
            guard end == text.length || !"+⁺⁻".contains(text.substring(with:NSRange(location:end,length:1))) else { return nil }
            let bracketed = Self.bracketed(literal)
            let unicodeRaised = literal.range(of:#"[¹²³⁰⁴-⁹]"#,options:.regularExpression) != nil
            var preceding = range.location - 1
            while preceding >= 0, range.location-preceding <= 6,
                  text.substring(with:NSRange(location:preceding,length:1)).trimmingCharacters(in:.whitespacesAndNewlines).isEmpty { preceding -= 1 }
            let validBase = preceding >= 0 && text.substring(with:NSRange(location:preceding,length:1))
                .range(of:#"[\p{Latin}.)\],;]"#,options:.regularExpression) != nil
            guard bracketed || unicodeRaised || validBase else { return nil }
            let linked: [(CGRect,Destination)]
            if !links.isEmpty, let bounds=page.selection(for:range)?.bounds(for:page) {
                linked=links.filter { $0.0.insetBy(dx:-1,dy:-1).contains(CGPoint(x:bounds.midX,y:bounds.midY)) }
            } else { linked=[] }
            let evidence = linked.count == 1 ? linked[0].1 : nil
            let scripted = validBase && Self.isRaised(range,on:page,after:preceding,attributed:attributed,source:raw)
            guard bracketed || unicodeRaised || scripted || (validBase && evidence != nil) else { return nil }
            return Reference(range:range,key:Self.referenceKey(literal),raised:unicodeRaised || scripted,destination:evidence)
        }
    }

    func layout(_ translation: String, original: String, sourceRange: NSRange? = nil) -> Layout {
        let source = Self.chemistry(original)
        let sourceKeys = Set(source.map(\.key))
        let refs = sourceRange.map { range in references.filter { NSIntersectionRange($0.range,range).length == $0.range.length } } ?? []
        let text = NSMutableString(string:translation)
        let whole = NSRange(location:0,length:text.length)
        var result = Layout(text:translation)
        var citations = Set<NSRange>()
        for (key, group) in Dictionary(grouping:refs,by:\.key) {
            let candidates = Self.citation.matches(in:translation,range:whole).compactMap { match -> NSRange? in
                let literal = text.substring(with:match.range)
                guard Self.referenceKey(literal) == key else { return nil }
                let offset = match.range.location
                if offset > 0 && !Self.bracketed(literal) &&
                    text.substring(with:NSRange(location:offset-1,length:1)).range(of:#"[A-Za-z0-9]"#,options:.regularExpression) != nil { return nil }
                return match.range
            }
            guard candidates.count == group.count else { continue }
            for (range,reference) in zip(candidates,group) {
                citations.insert(range)
                result.tokens.append(range)
                if reference.raised && !Self.bracketed(text.substring(with:range)) {
                    Self.hideSpaces(in:range,text:text)
                    result.marks.append(Mark(range:range,script:.raised))
                }
                if let destination=reference.destination { result.links.append(Link(range:range,destination:destination)) }
            }
        }
        for formula in Self.chemistry(translation) {
            let endsInReference = citations.contains { NSIntersectionRange($0,formula.range).length > 0 }
            let shortened = endsInReference ? citations.filter { NSIntersectionRange($0,formula.range).length > 0 }
                .map(\.location).min().map { NSRange(location:formula.range.location,length:$0-formula.range.location) } : nil
            let known = sourceKeys.contains(formula.key) || refs.contains { ref in
                // Some PDFs extract the superscript immediately after its chemical formula.
                sourceKeys.contains(formula.key + ref.key)
            }
            guard known else { continue }
            let range = shortened ?? formula.range
            guard range.length > 0 else { continue }
            result.tokens.append(range)
            for script in formula.scripts where NSMaxRange(script) <= NSMaxRange(range) {
                Self.hideSpaces(in:script,text:text)
                result.marks.append(Mark(range:script,script:.subscripted))
            }
        }
        let originalIons=Set(Self.ions(original).map(\.key))
        for charge in Self.ions(translation) where originalIons.contains(charge.key) {
            Self.hideSpaces(in:charge.script,text:text)
            result.tokens.append(charge.range)
            result.marks.append(Mark(range:charge.script,script:.raised))
        }
        if let sourceRange {
            for rule in printedScripts where NSIntersectionRange(sourceRange,rule.source)==rule.source {
                let matches=rule.pattern.matches(in:translation,range:whole)
                guard matches.count==1,let match=matches.first else { continue }
                result.marks.append(Mark(range:match.range(at:1),script:rule.script))
                if let integral=rule.integral { result.keepIntegral(match.range,at:integral) }
                else { result.tokens.append(match.range) }
            }
        }
        result.text = text as String
        return result
    }

    private static func ions(_ text: String) -> [(key:String,range:NSRange,script:NSRange)] {
        let raw=text as NSString
        return ion.matches(in:text,range:NSRange(location:0,length:raw.length)).compactMap { match in
            guard elements.contains(raw.substring(with:match.range(at:1))) else { return nil }
            return (formulaKey(raw.substring(with:match.range)),match.range,match.range(at:2))
        }
    }

    private static func chemistry(_ text: String) -> [(key:String,range:NSRange,scripts:[NSRange])] {
        let raw = text as NSString
        return formula.matches(in:text,range:NSRange(location:0,length:raw.length)).compactMap { match in
            let value = raw.substring(with:match.range)
            let terms = quantities.matches(in:value,range:NSRange(location:0,length:value.utf16.count))
            let tokens = terms.map { (value as NSString).substring(with:$0.range) }
            guard tokens.count >= 2,
                  tokens.allSatisfy({ token in
                    token.hasPrefix(")") || token.range(of:#"^[A-Z][a-z]?"#,options:.regularExpression)
                        .map { elements.contains(String(token[$0])) } == true
                  }) else { return nil }
            let scripts = terms.compactMap { term -> NSRange? in
                let number = term.range(at:2), spaces = term.range(at:1)
                guard number.location != NSNotFound else { return nil }
                return NSRange(location:match.range.location+spaces.location,length:spaces.length+number.length)
            }
            return (formulaKey(value),match.range,scripts)
        }
    }

    private static func formulaKey(_ value: String) -> String {
        value.precomposedStringWithCompatibilityMapping
            .replacingOccurrences(of:#"[ \t\u2060]"#,with:"",options:.regularExpression)
            .replacingOccurrences(of:#"[−–₋]"#,with:"-",options:.regularExpression)
    }

    private static func referenceKey(_ value: String) -> String {
        value.precomposedStringWithCompatibilityMapping
            .replacingOccurrences(of:#"[\[\] \t\u2060]"#,with:"",options:.regularExpression)
            .replacingOccurrences(of:#"[−–]"#,with:"-",options:.regularExpression)
            .replacingOccurrences(of:"，",with:",")
    }

    private static func bracketed(_ value: String) -> Bool {
        (value.hasPrefix("[") && value.hasSuffix("]")) || (value.hasPrefix("［") && value.hasSuffix("］"))
    }

    private static func isRaised(_ range: NSRange, on page: PDFPage, after preceding: Int,
                                 attributed:NSAttributedString?, source:String) -> Bool {
        if let attributed, attributed.string == source,
           let small = attributed.attribute(.font,at:range.location,effectiveRange:nil) as? NSFont,
           let base = attributed.attribute(.font,at:preceding,effectiveRange:nil) as? NSFont,
           let script = attributed.attribute(baseline,at:range.location,effectiveRange:nil) as? NSNumber {
            let normal = (attributed.attribute(baseline,at:preceding,effectiveRange:nil) as? NSNumber)?.doubleValue ?? 0
            let rise = script.doubleValue-normal
            if small.pointSize <= base.pointSize*0.92 && rise > max(0.35,base.pointSize*0.06) { return true }
        }
        let digit = page.selection(for:NSRange(location:range.location,length:1))?.bounds(for:page) ?? .null
        let before = page.selection(for:NSRange(location:preceding,length:1))?.bounds(for:page) ?? .null
        return !digit.isEmpty && !before.isEmpty && digit.height <= before.height*0.94 && digit.midY > before.midY+0.55 &&
            digit.minX >= before.minX && digit.minX-before.maxX < max(4,before.height*0.65)
    }

    private static func hideSpaces(in range: NSRange, text: NSMutableString) {
        for offset in range.location..<NSMaxRange(range) where [UInt16(32),9].contains(text.character(at:offset)) {
            text.replaceCharacters(in:NSRange(location:offset,length:1),with:"\u{2060}")
        }
    }
}
