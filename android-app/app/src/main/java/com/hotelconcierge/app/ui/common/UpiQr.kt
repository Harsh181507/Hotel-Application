package com.hotelconcierge.app.ui.common

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.hotelconcierge.app.data.PaymentInfo
import com.hotelconcierge.app.ui.rupees
import com.hotelconcierge.app.ui.theme.HC
import com.hotelconcierge.app.ui.upiUri

/** UPI QR for an exact amount, made on the phone from the hotel's UPI ID. */
@Composable
fun UpiQr(payment: PaymentInfo, amountPaise: Int, note: String, modifier: Modifier = Modifier, size: Dp = 220.dp) {
    val link = upiUri(payment, amountPaise, note).toString()
    val image = remember(link) {
        val m = QRCodeWriter().encode(link, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.MARGIN to 2, EncodeHintType.CHARACTER_SET to "UTF-8"))
        val dots = IntArray(m.width * m.height) { if (m[it % m.width, it / m.width]) android.graphics.Color.BLACK else android.graphics.Color.WHITE }
        Bitmap.createBitmap(dots, m.width, m.height, Bitmap.Config.ARGB_8888).asImageBitmap()
    }
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        Image(
            image, "UPI QR code for ${rupees(amountPaise)}", filterQuality = FilterQuality.None,
            modifier = Modifier.size(size).clip(RoundedCornerShape(16.dp)).background(Color.White).border(1.dp, HC.Border, RoundedCornerShape(16.dp)).padding(8.dp),
        )
        Text("Scan with any UPI app", color = HC.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 6.dp))
    }
}
