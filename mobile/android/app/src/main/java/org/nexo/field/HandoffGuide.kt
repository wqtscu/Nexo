package org.nexo.field

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

/** A read-only walkthrough. No sample record, matching ID or clipboard content is created. */
@Composable
internal fun HandoffGuide(book: Notebook, modifier: Modifier, inline: Boolean = false) {
    Column(modifier) {
        if (!inline) ScreenHeader(book, "交接示例") {
            TextButton(onClick = book::back) { Text("完成") }
        }
        Column(
            Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()).padding(22.dp),
            verticalArrangement = Arrangement.spacedBy(22.dp),
        ) {
            if (inline) {
                Image(painterResource(R.drawable.field_journal), null, Modifier.height(108.dp).align(Alignment.CenterHorizontally))
                Caption("从左侧选择记录，在这里查看详情。")
            }
            Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                Text("示例 · A17", color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold)
                Headline("换了夹具，容量就下降了？")
                Caption("以下是虚构示例，不会写入你的记录。")
            }
            GuideStep(R.drawable.ic_field, "在手机上记下现场",
                "先写一句标题，其他内容可以稍后补。也可以从「导入文字」粘贴获准使用的笔记或转写稿。")
            Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.secondaryContainer, RoundedCornerShape(18.dp))
                .padding(18.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                Text("更换夹具后首圈容量下降", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                RecordSection("观察", "A17 批次换夹具后，首圈容量下降 8%。")
                RecordSection("判断依据", "同批次未换夹具的工位读数稳定，可能与接触有关。")
                RecordSection("下一步", "调取各工位换夹具前后的测试数据。")
            }
            GuideStep(R.drawable.ic_desktop, "带回桌面核查",
                "在详情点「请桌面核查」，复制记录和问题到电脑上的 Nexo 新对话。附上原始数据，问题可以在记录外改写。")
            Text("“按工位分层后，差异还在吗？什么结果会推翻夹具假设？”",
                style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
            GuideStep(R.drawable.ic_paste, "把建议带回手机",
                "在桌面回复下选「复制到手机」，传回这台设备。在「跟进」粘贴整段建议，核对来源和原文后再确认追加。")
            RecordSection("示例追加到「下一步」", "比较同一工位更换前后的接触电阻，并保留没换夹具的对照。")
            HorizontalDivider()
            Caption("「项目」按项目或批次名称归组。「已复核」只表示看过记录。手机只在本机保存，不自动备份或同步。分享前请核对接收人。")
        }
    }
}

@Composable
private fun GuideStep(icon: Int, title: String, detail: String) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(painterResource(icon), null, tint = MaterialTheme.colorScheme.primary)
            Spacer(Modifier.width(10.dp))
            Text(title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        }
        Text(detail)
    }
}
