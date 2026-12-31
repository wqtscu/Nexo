package org.nexo.field

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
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
        if (!inline) ScreenHeader(book, "交接示例")
        Column(
            Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()).padding(22.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (inline) {
                Image(painterResource(R.drawable.field_journal), null, Modifier.height(120.dp).align(Alignment.CenterHorizontally))
                Caption("从左侧选择记录，在这里查看详情。")
            }
            Headline("换了夹具，容量就下降了？")
            Caption("以下为虚构示例，不会存入你的项目。")
            GuideStep("01", "手机记下发生的事")
            Caption("首页写一句观察，点向上箭头保存。可以顺着本机提示继续补充，也可以用「＋」选择要补充的内容。")
            Example(
                "A17  ·  更换夹具后首圈容量下降",
                "观察   首圈容量下降 8%，同批未换夹具的工位保持稳定。\n" +
                    "判断   怀疑夹具接触变化，暂时无法排除工位差异。\n" +
                    "下一步   核对各工位更换前后的原始曲线。",
            )
            GuideStep("02", "桌面对照原始数据")
            Caption("打开记录，选「请桌面核查」。在电脑上的新对话里粘贴全文，附上原始曲线和工位表。也可以在记录外另起一行提问。")
            Example("可以这样问", "按工位分层后，差异还在吗？什么结果会推翻夹具假设？")
            GuideStep("03", "把建议带回现场")
            Caption("在桌面回复下选「复制到手机」，把整段文字传回原手机。在首页点「＋」选择「粘贴桌面回复」，核对来源、记录和建议后确认追加。")
            Example("追加到原记录的「下一步」", "逐个工位比较更换前后。要是没换夹具的工位也有相似下降，先核对共同变化的条件。")
            Caption("复核标记只表示你已查看。记录保存在本机，分享前请检查编号、内容和接收方。记录改动后需要重新分享。")
            PrimaryAction("新建自己的记录", R.drawable.ic_add, !book.busy && !book.loadFailed) {
                book.newRecord()
            }
        }
    }
}

@Composable
private fun GuideStep(index: String, title: String) {
    Row(Modifier.padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(index, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.width(12.dp))
        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun Example(title: String, body: String) {
    val colors = MaterialTheme.colorScheme
    Column(
        Modifier.fillMaxWidth().background(colors.secondaryContainer, RoundedCornerShape(18.dp)).padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(title, color = colors.onSecondaryContainer, style = MaterialTheme.typography.titleSmall)
        Text(body, style = MaterialTheme.typography.bodyLarge)
    }
}
