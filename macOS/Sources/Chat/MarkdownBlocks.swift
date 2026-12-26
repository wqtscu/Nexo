import Foundation

// Parse block structure locally; inline formatting is handled by AttributedString.
// Raw HTML remains text, and rendering never loads remote media or scripts.
enum MarkdownBlock:Equatable {
    case paragraph(String), heading(Int,String), quote(String), list(String,String,Int), code(String,String), table([String],[[String]]), rule
}
enum MarkdownBlocks {
    static func preview(_ text:String)->String {
        for block in parse(text) {
            switch block {
            case .paragraph(let value),.heading(_,let value),.quote(let value),.list(_,let value,_): return value.replacingOccurrences(of:"\n",with:" ")
            case .table(let headers,_): return headers.joined(separator:" · ")
            case .code(let language,_): return language.isEmpty ? "代码":language+" 代码"
            case .rule: continue
            }
        }
        return ""
    }
    static func cells(_ text:String)->[String] {
        var line=text.trimmingCharacters(in:.whitespaces)
        if line.hasPrefix("|"){line.removeFirst()}
        if line.hasSuffix("|") && !line.hasSuffix("\\|"){line.removeLast()}
        var cells:[String]=[],cell="",escaped=false,code=false
        for char in line {
            if escaped {cell.append(char);escaped=false;continue}
            if char=="\\"{escaped=true;continue}
            if char=="`"{code.toggle()}
            if char=="|" && !code{cells.append(cell.trimmingCharacters(in:.whitespaces));cell=""}else{cell.append(char)}
        }
        if escaped{cell.append("\\")};cells.append(cell.trimmingCharacters(in:.whitespaces));return cells
    }
    static func parse(_ text:String)->[MarkdownBlock] {
        let lines=text.replacingOccurrences(of:"\r\n",with:"\n").components(separatedBy:"\n")
        var blocks:[MarkdownBlock]=[],index=0,paragraph:[String]=[]
        func flush(){if !paragraph.isEmpty{blocks.append(.paragraph(paragraph.joined(separator:"\n")));paragraph=[]}}
        func separator(_ text:String)->Bool {let entries=cells(text);return !entries.isEmpty && entries.allSatisfy{$0.range(of:"^:?-{3,}:?$",options:.regularExpression) != nil}}
        while index<lines.count {
            let raw=lines[index],line=raw.trimmingCharacters(in:.whitespaces)
            if line.isEmpty{flush();index+=1;continue}
            if line.hasPrefix("```") || line.hasPrefix("~~~") {
                flush();let fence=String(line.prefix(3)),language=String(line.dropFirst(3)).trimmingCharacters(in:.whitespaces);index+=1;var code:[String]=[]
                while index<lines.count && !lines[index].trimmingCharacters(in:.whitespaces).hasPrefix(fence){code.append(lines[index]);index+=1}
                blocks.append(.code(language,code.joined(separator:"\n")));if index<lines.count{index+=1};continue
            }
            if index+1<lines.count && line.contains("|") && separator(lines[index+1]) {
                flush();let headers=cells(line);index+=2;var rows:[[String]]=[]
                while index<lines.count && lines[index].contains("|") && !lines[index].trimmingCharacters(in:.whitespaces).isEmpty {let values=cells(lines[index]);rows.append(Array((values+Array(repeating:"",count:headers.count)).prefix(headers.count)));index+=1}
                blocks.append(.table(headers,rows));continue
            }
            if line.range(of:"^#{1,6}\\s+",options:.regularExpression) != nil {
                flush();let depth=line.prefix{$0=="#"}.count;blocks.append(.heading(depth,String(line.dropFirst(depth)).trimmingCharacters(in:.whitespaces)));index+=1;continue
            }
            if ["---","***","___"].contains(line){flush();blocks.append(.rule);index+=1;continue}
            if line.hasPrefix("> ") || line==">" {flush();blocks.append(.quote(String(line.dropFirst()).trimmingCharacters(in:.whitespaces)));index+=1;continue}
            if let range=line.range(of:"^(?:[-*+] |[0-9]+[.)] )",options:.regularExpression){
                flush();let marker=String(line[range]).trimmingCharacters(in:.whitespaces),content=String(line[range.upperBound...]);blocks.append(.list(["-","*","+"].contains(marker) ? "•":marker,content,min(6,(raw.count-line.count)/2)));index+=1;continue
            }
            paragraph.append(raw);index+=1
        }
        flush();return blocks
    }
}
