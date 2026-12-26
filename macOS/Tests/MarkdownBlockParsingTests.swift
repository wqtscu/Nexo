import Foundation
@main struct MarkdownBlocksTests {
 static func main(){
    let blocks=MarkdownBlocks.parse("## 阻抗比较\n\n| Si | −Z″max | Z′max |\n|---|---|---|\n|0%|2030|3944|\n|1%|2339|4750|\n\n- 这是结果\n- 这是文献\n\n```python\nprint(1)")
    precondition(blocks.count==5)
    precondition(blocks[0] == .heading(2,"阻抗比较"))
    precondition(blocks[1] == .table(["Si","−Z″max","Z′max"],[["0%","2030","3944"],["1%","2339","4750"]]))
    precondition(blocks[4] == .code("python","print(1)"))
    precondition(MarkdownBlocks.cells("| a\\|b | `x|y` |") == ["a|b","`x|y`"])
    precondition(MarkdownBlocks.parse("<script>alert(1)</script>")==[.paragraph("<script>alert(1)</script>")])
    precondition(MarkdownBlocks.preview("## 核对结果\n\n| A | B |\n|---|---|\n|1|2|")=="核对结果")
    precondition(MarkdownBlocks.preview("| A | B |\n|---|---|\n|1|2|")=="A · B")
    print("Markdown block structure, streamed code, escaped tables, inert HTML: passed")
 }
}
