package org.nexo.field

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.dp

// Same normalized control points as SignalDrawing in iOS FieldStyle.swift.
@Composable
internal fun SignalDrawing() {
    val ink = MaterialTheme.colorScheme.primary
    val paper = MaterialTheme.colorScheme.surface
    Canvas(Modifier.fillMaxWidth().height(96.dp)) {
        val w = size.width
        val h = size.height
        val point = Offset(w * .68f, h * .28f)
        val step = 16.dp.toPx()
        var x = point.x % step
        while (x < w) {
            var y = 10.dp.toPx()
            while (y < h) {
                drawCircle(ink.copy(alpha = .22f), .75.dp.toPx(), Offset(x, y))
                y += step
            }
            x += step
        }
        for (i in 8 downTo 0) {
            val d = i / 8f
            val trace = Path().apply {
                moveTo(0f, h * (.8f - .33f * d))
                cubicTo(.16f*w, h*(.8f - .5f*d), .18f*w, h*(.12f + .72f*d), .37f*w, h*(.6f + .16f*d))
                cubicTo(.52f*w, h*(1.02f - .7f*d), .56f*w, h*(.28f + .55f*d), point.x, point.y + .55f*d*h)
                cubicTo(.8f*w, h*(.28f + .55f*d), .82f*w, h*(.87f - .3f*d), w, h*(.63f - .33f*d))
            }
            drawPath(trace, ink.copy(alpha = if (i == 0) 1f else .34f),
                style = Stroke(if (i == 0) 2.2.dp.toPx() else 1.dp.toPx()))
        }
        drawLine(ink.copy(alpha = .5f), Offset(point.x, 4.dp.toPx()), Offset(point.x, h), 1.dp.toPx(),
            pathEffect = PathEffect.dashPathEffect(floatArrayOf(3.dp.toPx(), 4.dp.toPx())))
        val accent = Color(0xFFFF9500)
        drawCircle(accent.copy(alpha = .17f), 17.dp.toPx(), point)
        drawCircle(paper, 8.dp.toPx(), point)
        drawCircle(accent, 5.5.dp.toPx(), point)
    }
}
