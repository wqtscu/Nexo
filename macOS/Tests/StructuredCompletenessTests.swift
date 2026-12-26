import Foundation

@main struct StructuredCompletenessTests {
    static func main() throws {
        var failures=0
        func check(_ value:Bool,_ label:String) { print("\(value ? "PASS" : "FAIL") \(label)");if !value {failures += 1} }
        check(StructuredCompleteness.missing(nil),"absent value remains unknown")
        check(StructuredCompleteness.missing(NSNull()),"explicit null remains unknown")
        check(StructuredCompleteness.missing(" \n "),"whitespace is missing")
        check(!StructuredCompleteness.missing(0),"numeric zero is measured data")
        check(!StructuredCompleteness.missing("0"),"text zero is not missing")
        check(StructuredCompleteness.hints(payload:[:]).isEmpty,"legacy notes are not flooded with structure reminders")
        var experiment:[String:Any] = ["domain":"battery","sampleId":"","replicateKind":"unknown","fields":[:],"steps":[]]
        var payload:[String:Any] = ["status":"planned","structuredExperiment":experiment]
        check(StructuredCompleteness.hints(payload:payload).map(\.id)==["sample"],"empty plan gives one gentle provenance reminder")
        experiment["sampleId"]="SIM-001";experiment["replicateKind"]="independent";experiment["experimentalUnitId"]=""
        payload["structuredExperiment"]=experiment
        check(StructuredCompleteness.hints(payload:payload).map(\.id)==["unit"],"declared replicate with unknown unit is advisory")
        experiment["steps"]=[["id":"s1","type":"cycle","values":["current":0,"voltageMin":0,"voltageMax":4.2]]]
        payload["structuredExperiment"]=experiment;payload["status"]="complete"
        let original=try JSONSerialization.data(withJSONObject:payload,options:.sortedKeys)
        let hints=StructuredCompleteness.hints(payload:payload)
        check(hints.contains{$0.id=="date"},"missing execution date is not invented")
        check(hints.contains{$0.id=="mass" && $0.detail.contains("mAh/g")},"mass reminder is contextual to normalization")
        check(!hints.contains{$0.id.hasPrefix("step.")},"zero operation parameters do not trigger missing warnings")
        check(original == (try JSONSerialization.data(withJSONObject:payload,options:.sortedKeys)),"advice does not mutate or fill the record")
        experiment["domain"]="corrosion";experiment["steps"]=[["id":"s1","type":"immerse","values":["temperature":0]]]
        experiment["fields"]=["alloy":"SIM","medium":"", "temperature":25]
        payload["structuredExperiment"]=experiment
        let corrosion=StructuredCompleteness.hints(payload:payload)
        check(corrosion.contains{$0.id=="medium"},"selected corrosion procedure explains relevant missing medium")
        check(corrosion.contains{$0.id=="step.0" && $0.detail.contains("时长") && !$0.detail.contains("温度、")},"step-level unknown preserved, global conditions not silently copied")
        check(!corrosion.contains{$0.id=="mass" || $0.id=="area"},"unrelated normalization fields do not nag")
        experiment["steps"]=[["id":"s2","type":"weigh","values":["massBefore":0,"massAfter":NSNull()]]]
        payload["structuredExperiment"]=experiment
        check(StructuredCompleteness.hints(payload:payload).contains{$0.id=="step.0" && $0.detail.hasPrefix("测试后质量未记录")},"explicit null and zero stay distinct in selected operation")
        if failures>0 {exit(1)}
    }
}
