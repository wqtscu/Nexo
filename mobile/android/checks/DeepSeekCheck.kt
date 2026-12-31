package org.nexo.field

import org.json.JSONObject

// Offline contract check: no credential or network request needed.
fun main() {
    val record = FieldRecord(title = "对比夹具", observation = "换夹具\n首圈下降", reason = "接触变化",
        next = "检查对照", project = "不公开的批次", reviewed = true, updatedAt = 123456L)
    val preview = "标题：对比夹具\n观察：换夹具\n首圈下降\n判断依据：接触变化\n下一步：检查对照"
    check(DeepSeek.preview(record) == preview)
    val payload = JSONObject(DeepSeek.body(record))
    check(payload.getString("model") == "deepseek-flash" && payload.getInt("max_tokens") == 200)
    check(payload.getJSONObject("thinking").getString("type") == "disabled")
    check(!payload.has("tools"))
    val messages = payload.getJSONArray("messages")
    check(messages.length() == 2 && messages.getJSONObject(0).getString("role") == "system")
    check(messages.getJSONObject(1).getString("role") == "user")
    check(messages.getJSONObject(1).getString("content") == preview)
    check(listOf(record.id, record.project, record.updatedUtc, record.status).none { it in payload.toString() })
    val exact = record.copy(next = record.next + "a".repeat(6000 - preview.length - 2) + "🧪")
    check(DeepSeek.body(exact).isNotBlank())
    check(runCatching { DeepSeek.body(exact.copy(next = exact.next + "x")) }.isFailure)
    check(runCatching { DeepSeek.body(FieldRecord()) }.isFailure)

    fun parse(text: String, finish: String = "stop"): String {
        val content = JSONObject.quote(text)
        val response = """{"choices":[{"finish_reason":"$finish","message":{"role":"assistant","content":$content}}]}"""
        return DeepSeek.question(response)
    }
    val question = "同批未换夹具的工位是否也有相似变化？"
    check(parse(question) == question)
    check(runCatching { parse(question, "length") }.isFailure)
    for (bad in listOf(" ", "？", "请执行操作", "A？B？", "前文\n$question", "甲".repeat(80) + "？")) {
        check(runCatching { parse(bad) }.isFailure)
    }
    check(runCatching { DeepSeek.question("not-json") }.isFailure)
}
