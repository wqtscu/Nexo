import Foundation

@main struct StoreZoteroProbe {
    static func main() throws {
        let args=CommandLine.arguments
        let grant=URL(fileURLWithPath:args[2],isDirectory:true)
        let root=URL(fileURLWithPath:args[3],isDirectory:true)
        switch args[1] {
        case "capture":
            let result=try StoreZoteroAccess.copyDatabase(from:grant,to:root.appendingPathComponent("cache/store-zotero"))
            print(result.source.path)
        case "stage":
            let request=try Data(contentsOf:URL(fileURLWithPath:args[4]))
            let plan=try JSONDecoder().decode([Item].self,from:request)
            let staged=try StoreZoteroAccess.stageAttachments(plan.map{.init(ref:$0.ref,parts:$0.parts)},from:grant,root:root)
            let output=try JSONSerialization.data(withJSONObject:staged.map{["ref":$0.ref,"path":$0.path]})
            print(String(decoding:output,as:UTF8.self))
        default:
            throw NSError(domain:"StoreZoteroProbe",code:1)
        }
    }
    struct Item:Decodable {let ref:String;let parts:[String]}
}
